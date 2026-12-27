# PrintEase — Online Xerox & Document Printing Service

PrintEase is a campus print-shop web application built for **GM University campus**. Customers upload PDFs, images, or documents, choose printing and binding specifications, pay online via Razorpay or their PrintEase Wallet, and track orders to pickup. The shop owner manages live print queues, pickup kiosk handovers, transaction history, pricing, shop hours, and payment settings from the Owner Console.

---

## Production Architecture

```text
┌────────────────────────────────────────┐       ┌────────────────────────────────────────┐
│           STATIC FRONTEND              │       │              BACKEND API               │
│               (Vercel)                 │ ────> │                (Render)                │
│     https://printease1.vercel.app      │ HTTPS │  https://printease-g150.onrender.com   │
└────────────────────────────────────────┘       └────────────────────────────────────────┘
                   │                                                │
                   ▼                                                ▼
        React + TypeScript + Vite                       Node.js + Express (server.ts)
        (SPA with client-side routes)                   ├── Supabase (PostgreSQL, Auth, Storage)
                                                        └── Razorpay (Orders, Verify & Webhooks)
```

- **Frontend (Vercel)**: Hosts only the static React + Vite single-page application (`dist/`). All SPA routes (e.g., `/track/PE12345`, `/privacy`, `/terms`, `/refund-policy`, `/contact`) rewrite to `/index.html` with HTTP 200 via `vercel.json`.
- **Backend (Render)**: Runs the Express server from `server.ts` / `server/` (`npm start` -> `tsx server.ts`). Handles authentication, file uploads, server-side page counting, authoritative pricing, order lifecycle, wallet ledger, and Razorpay verification.
- **Database & Storage (Supabase)**: Stores orders, users, wallets, payment transactions, pricing, and shop status in PostgreSQL; stores customer documents in a private Supabase Storage bucket (`print-documents`) with signed URLs. Paid files stay in the customer's My Files until the customer deletes them; the shop can open them only while the order is in its 7-day list; unpaid files are removed after about a day.
- **Payments (Razorpay)**: Server-side order creation (`/api/create-order`), HMAC SHA-256 signature verification (`/api/verify-payment`), and webhook reconciliation (`/api/payments/webhook`).

---

## Environment Variables

### 1. Render (Backend Service)
Configure these in **Render Dashboard -> Your Web Service -> Environment**:

| Variable | Required | Description | Example |
|---|---|---|---|
| `NODE_ENV` | **Yes** | Runs Express in production security mode (enforces `JWT_SECRET` and strict CORS) | `production` |
| `PORT` | Auto / Optional | Port Render binds to (Render injects this automatically; defaults to `3000`) | `10000` |
| `FRONTEND_URL` | **Yes** | Allowed CORS frontend origin(s), comma-separated if multiple | `https://printease1.vercel.app` |
| `JWT_SECRET` | **Yes** | Long random secret (32+ chars) used to sign and verify auth tokens | `your-64-char-random-secret` |
| `OWNER_EMAIL` | **Yes** | Exact email address granted shop owner/admin privileges | `vinay8046d@gmail.com` |
| `SUPABASE_URL` | **Yes** | Your Supabase project URL | `https://your-project.supabase.co` |
| `SUPABASE_ANON_KEY` | **Yes** | Supabase public anon key (used for Auth OTP / login) | `eyJhbGciOi...` |
| `SUPABASE_SERVICE_ROLE_KEY` | **Yes** | Supabase service role key (server-only DB & private storage access) | `eyJhbGciOi...` |
| `SUPABASE_STORAGE_BUCKET` | Optional | Private Supabase Storage bucket for uploaded files (defaults to `print-documents`) | `print-documents` |
| `RAZORPAY_KEY_ID` | **Yes** (for live payments) | Razorpay Key ID (returned to frontend by `/api/create-order`) | `rzp_live_...` |
| `RAZORPAY_KEY_SECRET` | **Yes** (for live payments) | Razorpay Key Secret (server-only signature verification) | `your_razorpay_secret` |
| `RAZORPAY_WEBHOOK_SECRET` | **Yes** (for webhooks) | Razorpay Webhook Secret configured in Razorpay Dashboard for `/api/payments/webhook` | `your_webhook_secret` |

### 2. Vercel (Frontend Project)
Configure these in **Vercel Dashboard -> Project Settings -> Environment Variables** (also pre-configured in `.env.production` for production builds):

| Variable | Required | Description | Example |
|---|---|---|---|
| `VITE_API_BASE_URL` | **Yes** | Public HTTPS base URL of the Render backend API (no trailing slash) | `https://printease-g150.onrender.com` |
| `VITE_BASE_PATH` | Optional | Asset base path (defaults to `/`; leave unset on Vercel) | `/` |

---

## Deployment Checklist

### Backend on Render
1. Connect your repository as a **Web Service** on Render.
2. **Build Command**: `npm install`
3. **Start Command**: `npm start` (runs `tsx server.ts`)
4. Add all Render environment variables listed above.
5. Verify health after deploy:
   ```text
   GET https://printease-g150.onrender.com/api/health
   ```
6. In **Razorpay Dashboard -> Webhooks**, point the webhook URL to:
   ```text
   https://printease-g150.onrender.com/api/payments/webhook
   ```
   and copy the secret into `RAZORPAY_WEBHOOK_SECRET` on Render.

### Frontend on Vercel
1. Connect your repository to Vercel with **Framework Preset**: `Vite`.
2. **Build Command**: `npm run build`
3. **Output Directory**: `dist`
4. Set `VITE_API_BASE_URL=https://printease-g150.onrender.com` (also baked in via `.env.production`).
5. Public legal pages for Razorpay KYC / live activation are available without logging in at:
   - `/privacy` — Privacy Policy
   - `/terms` — Terms & Conditions
   - `/refund-policy` — Refund & Cancellation Policy
   - `/contact` — Contact Us

---

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Copy environment template and fill in local values
cp .env.example .env

# 3. Start full-stack dev server (Express API + Vite frontend on http://localhost:3000)
npm run dev

# 4. Type-check
npm run lint

# 5. Production frontend build
npm run build
```

---

## License

Apache-2.0 License.
