-- ==============================================================================
-- PrintEase — Supabase database setup
-- Run this whole file once in Supabase → SQL Editor → New query → Run.
-- Safe to run again: it only creates what is missing and never deletes data.
-- ==============================================================================

-- 1. Create Private Storage Bucket for Uploaded Print Documents
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'print-documents',
  'print-documents',
  false, -- Strictly PRIVATE: prevents public scraping, downloads require signed URLs
  52428800, -- 50 MB
  ARRAY[
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/jpg',
    'image/webp',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 52428800;


CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin', 'staff')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.shop_settings (
  id TEXT PRIMARY KEY DEFAULT 'default_shop',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  mode TEXT NOT NULL DEFAULT 'AUTO' CHECK (mode IN ('AUTO', 'FORCE_OPEN', 'FORCE_CLOSED')),
  opening_time TEXT NOT NULL DEFAULT '09:00',
  closing_time TEXT NOT NULL DEFAULT '20:00',
  message TEXT NOT NULL DEFAULT 'Shop is currently OPEN. Ready for print orders!',
  accepting_orders BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);
INSERT INTO public.shop_settings (id) VALUES ('default_shop') ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.pricing_settings (
  id TEXT PRIMARY KEY DEFAULT 'default_pricing',
  a4_bw NUMERIC(8,2) NOT NULL DEFAULT 1.00,
  a4_color NUMERIC(8,2) NOT NULL DEFAULT 5.00,
  a3_bw NUMERIC(8,2) NOT NULL DEFAULT 3.00,
  a3_color NUMERIC(8,2) NOT NULL DEFAULT 10.00,
  spiral_binding NUMERIC(8,2) NOT NULL DEFAULT 30.00,
  stapling NUMERIC(8,2) NOT NULL DEFAULT 5.00,
  lamination NUMERIC(8,2) NOT NULL DEFAULT 10.00,
  urgent_fee NUMERIC(8,2) NOT NULL DEFAULT 20.00,
  delivery_fee NUMERIC(8,2) NOT NULL DEFAULT 40.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.pricing_settings (id) VALUES ('default_pricing') ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.uploaded_files (
  id TEXT PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size BIGINT NOT NULL,
  page_count INT NOT NULL DEFAULT 1,
  page_count_source TEXT NOT NULL DEFAULT 'exact',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.orders (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_phone TEXT,
  file_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size BIGINT NOT NULL,
  mime_type TEXT NOT NULL,
  page_count INT NOT NULL,
  page_count_source TEXT NOT NULL DEFAULT 'exact',
  options JSONB NOT NULL,
  price_breakdown JSONB NOT NULL,
  price_locked BOOLEAN NOT NULL DEFAULT TRUE,
  payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PAID', 'FAILED', 'REFUNDED')),
  payment_id TEXT,
  payment_method TEXT,
  transaction_reference TEXT,
  order_status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT' CHECK (order_status IN (
    'PENDING_PAYMENT','PAID','RECEIVED','PRINTING','BINDING','READY_FOR_PICKUP','COMPLETED','CANCELLED','FAILED')),
  pickup_code TEXT NOT NULL,
  status_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ready_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_orders_customer_email ON public.orders(customer_email);
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON public.orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_order_status ON public.orders(order_status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders(created_at DESC);

CREATE TABLE IF NOT EXISTS public.payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  customer_id TEXT,
  customer_name TEXT,
  customer_contact TEXT,
  amount NUMERIC(10,2) NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  gateway_order_id TEXT NOT NULL DEFAULT '',
  gateway_payment_id TEXT,
  transaction_reference TEXT NOT NULL UNIQUE,
  payment_method TEXT NOT NULL,
  upi_app TEXT,
  utr_number TEXT,
  upi_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('SUCCESS', 'FAILED', 'PENDING', 'REFUNDED')),
  gateway_status TEXT,
  signature_verified BOOLEAN NOT NULL DEFAULT FALSE,
  owner_verification_status TEXT DEFAULT 'PENDING',
  owner_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON public.payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON public.payments(status);
CREATE INDEX IF NOT EXISTS idx_payments_created_at ON public.payments(created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_unique_gateway_payment_id
  ON public.payments(gateway_payment_id)
  WHERE gateway_payment_id IS NOT NULL AND gateway_payment_id <> '';

CREATE TABLE IF NOT EXISTS public.wallets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  balance NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  order_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('CREDIT', 'DEBIT', 'REFUND', 'ADJUSTMENT')),
  amount NUMERIC(10,2) NOT NULL,
  balance_before NUMERIC(10,2) NOT NULL,
  balance_after NUMERIC(10,2) NOT NULL,
  reference_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'SUCCESS',
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY,
  recipient_role TEXT NOT NULL DEFAULT 'customer' CHECK (recipient_role IN ('customer', 'owner', 'all')),
  recipient_email TEXT,
  order_id TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'order_new',
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON public.notifications(recipient_role, recipient_email);

CREATE TABLE IF NOT EXISTS public.owner_payment_settings (
  id TEXT PRIMARY KEY DEFAULT 'default_payment_settings',
  shop_phone TEXT DEFAULT '',
  upi_id TEXT NOT NULL DEFAULT '',
  phonepe_number TEXT DEFAULT '',
  gpay_number TEXT DEFAULT '',
  paytm_number TEXT DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  account_holder_name TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  ifsc_code TEXT NOT NULL DEFAULT '',
  branch_name TEXT DEFAULT '',
  qr_code_data TEXT,
  qr_code_image TEXT,
  qr_label TEXT DEFAULT '',
  gateway_provider TEXT DEFAULT 'razorpay',
  gateway_mode TEXT DEFAULT 'live',
  gateway_merchant_id TEXT,
  gateway_key_id TEXT,
  gateway_webhook_secret TEXT,
  auto_settlement_enabled BOOLEAN DEFAULT TRUE,
  settlement_frequency TEXT DEFAULT 'instant',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);
INSERT INTO public.owner_payment_settings (id) VALUES ('default_payment_settings') ON CONFLICT (id) DO NOTHING;

-- Row Level Security: everything locked; only the server (service_role key) can read/write.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uploaded_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_payment_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view shop settings" ON public.shop_settings;
DROP POLICY IF EXISTS "Public can view pricing settings" ON public.pricing_settings;
CREATE POLICY "Public can view shop settings" ON public.shop_settings FOR SELECT USING (true);
CREATE POLICY "Public can view pricing settings" ON public.pricing_settings FOR SELECT USING (true);

-- Create profile rows for people who already signed up before the tables existed
INSERT INTO public.users (id, email, name, phone, role, status)
SELECT u.id, lower(u.email),
       COALESCE(u.raw_user_meta_data->>'name', u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
       COALESCE(u.phone, u.raw_user_meta_data->>'phone', ''),
       'customer', 'active'
FROM auth.users u
WHERE u.email IS NOT NULL
ON CONFLICT DO NOTHING;

-- Upgrades for databases created with an older version of this file
ALTER TABLE public.uploaded_files ADD COLUMN IF NOT EXISTS page_count_source TEXT NOT NULL DEFAULT 'exact';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS page_count_source TEXT NOT NULL DEFAULT 'exact';
ALTER TABLE public.owner_payment_settings ADD COLUMN IF NOT EXISTS qr_code_data TEXT;
ALTER TABLE public.owner_payment_settings ADD COLUMN IF NOT EXISTS qr_code_image TEXT;

-- ---------------------------------------------------------------------------
-- Customer ratings (one per completed order). Only the server (service role) reads/writes.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id TEXT NOT NULL UNIQUE,
  user_id UUID,
  customer_name TEXT,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT CHECK (comment IS NULL OR char_length(comment) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_order_feedback_created_at ON public.order_feedback(created_at DESC);
ALTER TABLE public.order_feedback ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Holidays (shop closed all day) and paper stock tracker
-- ---------------------------------------------------------------------------
ALTER TABLE public.shop_settings ADD COLUMN IF NOT EXISTS holidays JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS public.paper_stock (
  paper_size TEXT PRIMARY KEY CHECK (paper_size IN ('A4', 'A3')),
  sheets INTEGER NOT NULL DEFAULT 0 CHECK (sheets >= 0),
  low_alert INTEGER NOT NULL DEFAULT 500 CHECK (low_alert >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.paper_stock ENABLE ROW LEVEL SECURITY;

-- ------------------------------------------------------------------
-- Phone notifications (Web Push). Server-only: locked from anon/authenticated.
-- ------------------------------------------------------------------
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  user_id text not null,
  email text not null default '',
  role text not null default 'customer',
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_subscriptions_email_idx on public.push_subscriptions (email);
create index if not exists push_subscriptions_role_idx on public.push_subscriptions (role);

-- Holds the server's push signing key pair (created automatically on first use)
create table if not exists public.app_secrets (
  name text primary key,
  value jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;
alter table public.app_secrets enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
revoke all on public.app_secrets from anon, authenticated;

-- ------------------------------------------------------------------
-- Stray storage files (no upload record) that the server's hourly clean-up may delete.
-- Never returns a file used by a PAID order from the last 7 days.
-- ------------------------------------------------------------------
create or replace function public.storage_orphan_files(min_age_hours int default 26)
returns table(bucket_id text, name text)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id::text, o.name::text
  from storage.objects o
  where o.created_at < now() - make_interval(hours => greatest(min_age_hours, 1))
    and o.name not like '%.emptyFolderPlaceholder'
    and not exists (
      select 1 from public.uploaded_files u
      where u.storage_path = o.name and coalesce(u.is_deleted, false) = false
    )
    and (
      o.created_at < now() - interval '7 days'
      or not exists (
        select 1 from public.orders ord
        where upper(coalesce(ord.payment_status, '')) in ('PAID', 'SUCCESS')
          and ord.created_at > now() - interval '7 days'
          and (
            (ord.file_id is not null and position(ord.file_id::text in o.name) > 0)
            or exists (
              select 1 from jsonb_array_elements(
                case when jsonb_typeof(ord.options -> 'extra_files') = 'array' then ord.options -> 'extra_files' else '[]'::jsonb end
              ) ef
              where ef ->> 'file_id' is not null and position(ef ->> 'file_id' in o.name) > 0
            )
          )
      )
    )
  order by o.created_at
  limit 500;
$$;
revoke all on function public.storage_orphan_files(int) from public, anon, authenticated;
grant execute on function public.storage_orphan_files(int) to service_role;

-- Files a customer paid to print stay in their "My Files" until they delete them
alter table public.uploaded_files add column if not exists keep_for_customer boolean not null default false;

-- Speed: indexes for looking up a customer's payments and files
create index if not exists idx_payments_user_id on public.payments (user_id);
create index if not exists idx_uploaded_files_user_id on public.uploaded_files (user_id);

-- Backups: the server creates a PRIVATE storage bucket named "backups" by itself and keeps
-- the newest 14 daily JSON backups there (owner downloads them from Owner Profile).
