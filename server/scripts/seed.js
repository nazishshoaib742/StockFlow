require('dotenv').config();
const mongoose=require('mongoose'),bcrypt=require('bcryptjs'),M=require('../models');
(async()=>{const {MONGODB_URI,DEMO_PASSWORD}=process.env;if((DEMO_PASSWORD||'').length<8)throw new Error('Set DEMO_PASSWORD (8+ characters)');
 await mongoose.connect(MONGODB_URI);if(await M.User.exists({}))throw new Error('Database is not empty; seed skipped.');
 const passwordHash=await bcrypt.hash(DEMO_PASSWORD,12);
 const [u]=await M.User.create(['admin','manager','staff'].map(role=>({name:'Demo '+role,email:role+'@stockflow.test',role,passwordHash})));
 const s=await M.Supplier.create({name:'Northline Supply',contactPerson:'Sara Khan',email:'sales@northline.test'});
 const list=await M.Product.create([['KB-100','Mechanical keyboard',45,28,60],['MS-200','Wireless mouse',20,11,8],['MN-270','27-inch monitor',210,160,15],['CB-010','USB-C cable',8,3,0],['DK-500','Docking station',95,66,25]].map(([sku,name,unitPrice,costPrice,stockQuantity])=>({sku,name,unitPrice,costPrice,stockQuantity,reorderLevel:10,category:'Electronics',supplierId:s._id})));
 for(let m=0;m<12;m++){const p=list[m%5],type=m%3?'sale':'purchase',q=3+m%4,price=type==='sale'?p.unitPrice:p.costPrice,createdAt=new Date(Date.now()-m*15*864e5);
  const o=await M.Order.create({orderNumber:'DEMO-'+(1000+m),type,status:m?'completed':'pending',customerOrSupplierName:type==='sale'?'Walk-in customer':s.name,createdBy:u._id,createdAt,items:[{productId:p._id,sku:p.sku,name:p.name,quantity:q,unitPrice:price,subtotal:q*price}],totalAmount:q*price});
  await M.AuditLog.create({action:'CREATE',entityType:'Order',entityId:o._id,performedBy:u._id,afterData:o.toObject()})}
 console.log('Seeded.');await mongoose.disconnect()})().catch(async e=>{console.error(e.message);await mongoose.disconnect();process.exitCode=1});
