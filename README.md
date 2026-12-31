# StockFlow
React + Express + MongoDB Atlas inventory, orders and audit log.

## Atlas
Create a cluster and database user, allow your IP under Network Access, copy the URI (database name stockflow). Atlas clusters support the transactions used here; a standalone local MongoDB does not.

## Run (PowerShell, two windows, from StockFlow)
    cd server; npm install; Copy-Item .env.example .env; notepad .env; npm run seed; npm start
    cd client; npm install; npm run dev
Open http://localhost:5173. Demo accounts: admin@, manager@ and staff@stockflow.test, password = DEMO_PASSWORD.

## Deploy
Backend on Render: root `server`, build `npm install`, start `npm start`, set the .env values with NODE_ENV=production.
Frontend on Vercel: root `client`. Add client/vercel.json so the cookie stays same-site, using your Render hostname:
    {"rewrites":[{"source":"/api/:path*","destination":"https://YOUR-SERVICE.onrender.com/api/:path*"}]}

## Stock rules
Sales deduct on confirm and restore on cancel. Purchases add stock on completion.

## Not yet included
Refresh tokens, restore and hard delete, product edit screen, category and sort controls, multi-line order form, supplier edit/detail, audit filters and paging, orders CSV, weekly trend, global search, collapsible sidebar, styled modals.
