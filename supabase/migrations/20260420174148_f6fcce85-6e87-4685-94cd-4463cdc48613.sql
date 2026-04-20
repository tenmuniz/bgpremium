ALTER TABLE public.whatsapp_recipients
ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'contact'
CHECK (kind IN ('contact', 'group'));