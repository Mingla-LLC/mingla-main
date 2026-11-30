-- #4640 — the paid Host forms already allow Website as the visitor's main
-- online page. Keep that truthful value all the way into the canonical booking
-- row instead of forcing a made-up social network or rejecting the booking.

BEGIN;

ALTER TABLE public.book_call_leads
  DROP CONSTRAINT IF EXISTS book_call_leads_social_platform_check;

ALTER TABLE public.book_call_leads
  ADD CONSTRAINT book_call_leads_social_platform_check
  CHECK (social_platform IN (
    'instagram', 'tiktok', 'facebook', 'x', 'youtube', 'linkedin', 'website'
  ));

COMMIT;
