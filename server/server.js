require('dotenv').config();
const express=require('express'),mongoose=require('mongoose'),jwt=require('jsonwebtoken'),bcrypt=require('bcryptjs'),{z}=require('zod'),crypto=require('crypto');
const {User,Supplier,Product,Order,AuditLog}=require('./models');
const {MONGODB_URI,JWT_SECRET,CLIENT_URL,NODE_ENV,PORT=5000}=process.env;
if(!MONGODB_URI||!JWT_SECRET)throw new Error('Set MONGODB_URI and JWT_SECRET');
const app=express(),prod=NODE_ENV==='production';
app.set('trust proxy',1);
app.use(require('helmet')(),require('cors')({origin:CLIENT_URL,credentials:true}),express.json({limit:'100kb'}),require('cookie-parser')(),require('express-rate-limit')({windowMs:9e5,limit:600}));
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const ok=(res,data)=>res.json({success:true,data});
const audit=(req,action,entityType,doc,beforeData,session)=>AuditLog.create([{action,entityType,entityId:doc._id,performedBy:req.user._id,beforeData,afterData:doc.toObject?.()??doc,ipAddress:req.ip}],{session});
const tx=async fn=>{let out;await mongoose.connection.transaction(async s=>{out=await fn(s)});return out};
app.get('/api/health',(req,res)=>ok(res,{database:mongoose.connection.readyState===1?'connected':'disconnected'}));
const loginLimit=require('express-rate-limit')({windowMs:9e5,limit:15});
app.post('/api/auth/:mode',loginLimit,async(req,res,next)=>{const {mode}=req.params;if(mode==='logout')return ok(res.clearCookie('token'),null);
 if(!['login','register'].includes(mode))return next();
 const b=z.object({email:z.string().email(),password:z.string().min(8),name:z.string().min(2).optional()}).parse(req.body),email=b.email.toLowerCase();
 let u;if(mode==='register'){u=await User.create({name:b.name||email,email,passwordHash:await bcrypt.hash(b.password,12)})}
 else{u=await User.findOne({email}).select('+passwordHash');if(!u||!u.isActive||!await bcrypt.compare(b.password,u.passwordHash))fail(401,'Invalid email or password')}
 u.lastLogin=new Date();await u.save();req.user=u;await audit(req,'LOGIN','User',{_id:u._id,email});
 res.cookie('token',jwt.sign({id:u.id},JWT_SECRET,{expiresIn:'8h'}),{httpOnly:true,sameSite:'strict',secure:prod,maxAge:288e5});ok(res,{name:u.name,role:u.role})});
app.use('/api',async(req,res,next)=>{try{req.user=await User.findById(jwt.verify(req.cookies.token,JWT_SECRET).id)}catch{}if(!req.user?.isActive)fail(401,'Please sign in');next()});
const role=(...r)=>(req,res,next)=>r.includes(req.user.role)?next():fail(403,'You do not have permission');
const boss=role('admin','manager'),admin=role('admin');
app.get('/api/me',(req,res)=>ok(res,{name:req.user.name,role:req.user.role}));

const filter=q=>{const f={isDeleted:false};if(q.search){const r=new RegExp(String(q.search).slice(0,50).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i');f.$or=[{sku:r},{name:r}]}
 if(q.category)f.category=String(q.category);
 if(q.stock==='out_of_stock')f.stockQuantity=0;
 if(q.stock==='low_stock')Object.assign(f,{stockQuantity:{$gt:0},$expr:{$lte:['$stockQuantity','$reorderLevel']}});
 if(q.stock==='in_stock')f.$expr={$gt:['$stockQuantity','$reorderLevel']};return f};
app.get('/api/products',async(req,res)=>{const page=Math.max(1,+req.query.page||1),limit=10,f=filter(req.query);const total=await Product.countDocuments(f);
 ok(res,{items:await Product.find(f).sort('name').skip((page-1)*limit).limit(limit),page,limit,total,totalPages:Math.ceil(total/limit)})});
const text=z.string().trim().min(1),amount=z.coerce.number().min(0);
const productIn=z.object({sku:text,name:text,category:text,unitPrice:amount,costPrice:amount,stockQuantity:amount.int(),reorderLevel:amount.int()});
app.post('/api/products',boss,async(req,res)=>{const p=await Product.create(productIn.parse(req.body));await audit(req,'CREATE','Product',p);ok(res,p)});
app.put('/api/products/:id',boss,async(req,res)=>{const data=productIn.omit({stockQuantity:true}).partial().parse(req.body);const old=await Product.findById(req.params.id).lean()||fail(404,'Not found');
 const p=await Product.findByIdAndUpdate(req.params.id,data,{new:true,runValidators:true});await audit(req,'UPDATE','Product',p,old);ok(res,p)});
app.delete('/api/products/:id',boss,async(req,res)=>{const p=await Product.findByIdAndUpdate(req.params.id,{isDeleted:true},{new:true})||fail(404,'Not found');await audit(req,'DELETE','Product',p);ok(res,p)});
const shift=async(req,pid,delta,session,reason)=>{const p=await Product.findOneAndUpdate({_id:pid,isDeleted:false,stockQuantity:{$gte:-delta}},{$inc:{stockQuantity:delta}},{new:true,session})||fail(409,'Insufficient stock or product unavailable');
 await audit(req,'STOCK_ADJUST','Product',{_id:p._id,sku:p.sku,stockQuantity:p.stockQuantity,reason},{stockQuantity:p.stockQuantity-delta},session)};
app.patch('/api/products/:id/adjust-stock',async(req,res)=>{const {delta,reason}=z.object({delta:z.coerce.number().int(),reason:z.enum(['damaged','restock','recount'])}).parse(req.body);
 if(req.user.role==='staff'&&Math.abs(delta)>20)fail(403,'Staff can adjust up to 20 units');await tx(s=>shift(req,req.params.id,delta,s,reason));ok(res,null)});

app.get('/api/orders',async(req,res)=>ok(res,await Order.find().sort('-createdAt').limit(100)));
app.post('/api/orders',async(req,res)=>{const b=z.object({type:z.enum(['sale','purchase']),customerOrSupplierName:text,items:z.array(z.object({sku:text,quantity:z.coerce.number().int().positive()})).min(1)}).parse(req.body);
 const items=[];for(const i of b.items){const p=await Product.findOne({sku:i.sku,isDeleted:false})||fail(400,'Unknown SKU '+i.sku);const unitPrice=b.type==='sale'?p.unitPrice:p.costPrice;items.push({productId:p._id,sku:p.sku,name:p.name,quantity:i.quantity,unitPrice,subtotal:unitPrice*i.quantity})}
 const o=await Order.create({...b,items,totalAmount:items.reduce((a,i)=>a+i.subtotal,0),createdBy:req.user._id,orderNumber:(b.type==='sale'?'SO-':'PO-')+crypto.randomBytes(4).toString('hex').toUpperCase()});await audit(req,'CREATE','Order',o);ok(res,o)});
app.patch('/api/orders/:id/status',boss,async(req,res)=>{const to=z.enum(['confirmed','completed','cancelled']).parse(req.body.status);
 await tx(async session=>{const o=await Order.findById(req.params.id).session(session)||fail(404,'Not found');const from=o.status;
  if(!({pending:['confirmed','cancelled'],confirmed:['completed','cancelled']}[from]||[]).includes(to))fail(409,`Cannot change ${from} to ${to}`);
  const sign=o.type==='sale'&&to==='confirmed'?-1:o.type==='sale'&&from==='confirmed'&&to==='cancelled'?1:o.type==='purchase'&&to==='completed'?1:0;
  if(sign)for(const i of o.items)await shift(req,i.productId,sign*i.quantity,session,o.orderNumber);
  o.status=to;await o.save({session});await audit(req,'ORDER_STATUS','Order',o,{status:from},session)});ok(res,null)});

app.get('/api/suppliers',async(req,res)=>ok(res,await Supplier.find().sort('name')));
app.post('/api/suppliers',boss,async(req,res)=>{const s=await Supplier.create(z.object({name:text,contactPerson:z.string().optional(),email:z.string().optional(),phone:z.string().optional()}).parse(req.body));await audit(req,'CREATE','Supplier',s);ok(res,s)});
app.get('/api/analytics',async(req,res)=>{const sold={type:'sale',status:'completed'},since=new Date(Date.now()-30*864e5);
 const [value,low,revenue,pending,trend,top]=await Promise.all([
  Product.aggregate([{$match:{isDeleted:false}},{$group:{_id:null,v:{$sum:{$multiply:['$stockQuantity','$costPrice']}}}}]),
  Product.find({isDeleted:false,$expr:{$lte:['$stockQuantity','$reorderLevel']}}).limit(20),
  Order.aggregate([{$match:{...sold,createdAt:{$gte:since}}},{$group:{_id:null,v:{$sum:'$totalAmount'}}}]),
  Order.countDocuments({status:'pending'}),
  Order.aggregate([{$match:{status:'completed'}},{$group:{_id:{$dateToString:{format:'%Y-%m',date:'$createdAt'}},sales:{$sum:{$cond:[{$eq:['$type','sale']},'$totalAmount',0]}},purchases:{$sum:{$cond:[{$eq:['$type','purchase']},'$totalAmount',0]}}}},{$sort:{_id:1}}]),
  Order.aggregate([{$match:sold},{$unwind:'$items'},{$group:{_id:'$items.name',qty:{$sum:'$items.quantity'}}},{$sort:{qty:-1}},{$limit:5}])]);
 ok(res,{value:value[0]?.v||0,low,revenue:revenue[0]?.v||0,pending,trend,top})});
app.get('/api/audit-logs',admin,async(req,res)=>ok(res,await AuditLog.find().sort('-createdAt').limit(100).populate('performedBy','name')));
app.get('/api/users',admin,async(req,res)=>ok(res,await User.find()));
app.patch('/api/users/:id',admin,async(req,res)=>{const data=z.object({role:z.enum(['admin','manager','staff']).optional(),isActive:z.boolean().optional()}).parse(req.body);if(req.params.id===req.user.id)fail(400,'You cannot change your own account');
 const old=await User.findById(req.params.id).lean()||fail(404,'Not found');const u=await User.findByIdAndUpdate(req.params.id,data,{new:true});await audit(req,'UPDATE','User',u,old);ok(res,u)});
app.get('/api/export/products',boss,async(req,res)=>{const cell=v=>`"${String(v).replace(/^[=+\-@]/,"'$&").replace(/"/g,'""')}"`;const rows=await Product.find(filter(req.query));
 res.attachment('products.csv').send(['SKU,Name,Category,Stock,Price',...rows.map(p=>[p.sku,p.name,p.category,p.stockQuantity,p.unitPrice].map(cell).join(','))].join('\n'))});
app.use((req,res)=>res.status(404).json({success:false,message:'Not found'}));
app.use((e,req,res,next)=>{const status=e instanceof z.ZodError||e.name==='CastError'||e.name==='ValidationError'?400:e.code===11000?409:e.status||500;if(status===500)console.error(e);
 res.status(status).json({success:false,message:e instanceof z.ZodError?'Check the highlighted values: '+e.errors.map(x=>x.path.join('.')).join(', '):e.code===11000?'That value already exists':status===500?'Server error':e.message,errors:e.errors})});
mongoose.connect(MONGODB_URI).catch(e=>console.error(e.message));
if(require.main===module)app.listen(PORT,()=>console.log('API on '+PORT));
module.exports=app;