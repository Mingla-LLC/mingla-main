-- issue #3281 bundle 7a: an experience priced per stop keeps its ticket, so
-- its add-ons stay attached.
--
-- The gap. issue_3281_apply_experience_price_options is called on every draft
-- save and every publish of an experience. With no price options (an
-- experience priced per stop sends none) it soft-deleted every active ticket
-- row and inserted a new "Standard" one with a new id. Add-on links are
-- keyed by the ticket's id, so an add-on attached to that ticket vanished at
-- the next save and buyers were never offered it. On a published experience
-- with a sale it also retired the sold ticket row.
--
-- The fix, in that one branch only. When an active ticket row exists, one of
-- them is kept and updated in place to the Standard values; only the others
-- are retired; a row is inserted only when there is none. Which one is kept:
-- a row with a live ticket first, then a row with an add-on link, then the
-- lowest display_order (created_at, id).
--   - The kept row gets exactly what the insert wrote, and its unit and
--     sale-window columns are cleared (a per-stop ticket is priced per
--     person and has no sale window).
--     So are its validity window, day list and password hash.
--   - A kept row that already has a live ticket is never repriced: a
--     different total, or a row sold per group or per block (a per-stop
--     ticket is per person), raises price_change_with_sales, the error the
--     options branch already raises; otherwise the capacity is updated and
--     the row is made buyable again (shown, not paused, no sale window),
--     because a per-stop experience has no control to undo those. Its name,
--     price and limits stay as sold.
--   - A second row that also has a live ticket is never retired: that too
--     raises price_change_with_sales (the options branch refuses to remove a
--     sold option the same way).
--   - p_has_sales = true still raises first, as before.
-- The options branch, the signature, SECURITY DEFINER, search_path and the
-- grants (service_role only) are untouched. The returned id is now the kept
-- row's; no caller reads it.
--
-- Technique: the live definition is pinned by md5 and the branch is replaced
-- in place, found exactly once (as in
-- 20290318003281_issue_3281_card_from_price.sql).
-- This does not re-attach add-ons a draft already lost. Their link rows still
-- exist, pointing at the retired ticket.
-- Safe before or after the merge. Undo: restore this function's previous
-- definition (md5 above); nothing else depends on the change.
-- Gate: __tests__/issue_3281_per_stop_keeps_ticket.implementor.pg17.test.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $drift$
DECLARE v_actual text;
  c_sig constant text := 'public.issue_3281_apply_experience_price_options(uuid,text,text,integer,integer,jsonb,boolean)';
  c_md5 constant text := '3a2d433b8ff9e0b663c439e8cdcc85e5';
BEGIN
  SELECT md5(pg_get_functiondef(c_sig::regprocedure)) INTO v_actual;
  IF v_actual IS DISTINCT FROM c_md5 THEN
    RAISE EXCEPTION 'issue #3281 per stop keeps ticket drift: % expected %, got %', c_sig, c_md5, v_actual;
  END IF;
END;
$drift$;

-- Invariant I-3281-PER-STOP-KEEPS-TICKET (declared in __tests__/issue_3281_per_stop_keeps_ticket.implementor.pg17.test.sql).
-- (A function, not a bare DO block: the static gate that reads every
-- migration's DDL refuses an EXECUTE it cannot see the text of in a DO block.)
CREATE FUNCTION pg_temp.issue_3281_per_stop_patch() RETURNS void
LANGUAGE plpgsql
AS $patch$
DECLARE
  c_sig constant text := 'public.issue_3281_apply_experience_price_options(uuid,text,text,integer,integer,jsonb,boolean)';
  c_old constant text := $old$    UPDATE public.ticket_types
       SET deleted_at = now()
     WHERE event_id = p_event_id AND deleted_at IS NULL;
    INSERT INTO public.ticket_types ($old$;
  c_new constant text := $new$    -- issue #3281: keep one ticket row and update it in place, so what points
    -- at it (add-on links, sold tickets, open checkouts) survives a save.
    SELECT tt.id INTO v_first
      FROM public.ticket_types tt
     WHERE tt.event_id = p_event_id AND tt.deleted_at IS NULL
     ORDER BY (EXISTS (SELECT 1 FROM public.tickets t
                        WHERE t.ticket_type_id = tt.id
                          AND t.status NOT IN ('void', 'refunded'))) DESC,
              (EXISTS (SELECT 1 FROM public.ticket_add_on_links l
                        WHERE l.ticket_type_id = tt.id)) DESC,
              tt.display_order, tt.created_at, tt.id
     LIMIT 1;
    IF v_first IS NOT NULL THEN
      SELECT * INTO v_old FROM public.ticket_types WHERE id = v_first FOR UPDATE;
      SELECT count(*)::integer INTO v_sold
        FROM public.tickets t
       WHERE t.ticket_type_id = v_first
         AND t.status NOT IN ('void', 'refunded');
      IF v_sold > 0 AND (
           v_old.price_cents IS DISTINCT FROM p_legacy_total_cents
           OR v_old.price_basis IS DISTINCT FROM 'person'
           OR v_old.block_minutes IS NOT NULL OR v_old.min_blocks IS NOT NULL
           OR v_old.max_blocks IS NOT NULL OR v_old.group_max IS NOT NULL) THEN
        RAISE EXCEPTION 'price_change_with_sales';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.ticket_types other
          JOIN public.tickets t ON t.ticket_type_id = other.id
         WHERE other.event_id = p_event_id AND other.deleted_at IS NULL AND other.id <> v_first
           AND t.status NOT IN ('void', 'refunded')) THEN
        RAISE EXCEPTION 'price_change_with_sales';
      END IF;
      UPDATE public.ticket_types
         SET deleted_at = now()
       WHERE event_id = p_event_id AND deleted_at IS NULL AND id <> v_first;
      IF v_sold > 0 THEN
        UPDATE public.ticket_types
           SET quantity_total = CASE WHEN p_capacity IS NULL OR p_capacity <= 0 THEN NULL ELSE p_capacity END,
               is_unlimited = (p_capacity IS NULL OR p_capacity <= 0),
               -- A per-stop experience has no control for these, so a kept
               -- row must not stay hidden, paused or outside a sale window.
               is_hidden = false, is_disabled = false,
               available_online = true, available_in_person = true,
               sale_start_at = NULL, sale_end_at = NULL
         WHERE id = v_first;
      ELSE
        UPDATE public.ticket_types
           SET name = 'Standard', description = NULL,
               price_cents = p_legacy_total_cents, currency = p_currency,
               quantity_total = CASE WHEN p_capacity IS NULL OR p_capacity <= 0 THEN NULL ELSE p_capacity END,
               is_unlimited = (p_capacity IS NULL OR p_capacity <= 0),
               is_free = (p_legacy_total_cents = 0),
               min_purchase_qty = 1, max_purchase_qty = NULL,
               is_hidden = false, is_disabled = false, requires_approval = false, allow_transfers = true,
               password_protected = false, available_online = true, available_in_person = true,
               waitlist_enabled = false, display_order = 0, price_basis = 'person',
               block_minutes = NULL, min_blocks = NULL, max_blocks = NULL, group_max = NULL,
               sale_start_at = NULL, sale_end_at = NULL,
               validity_start_at = NULL, validity_end_at = NULL,
               valid_occurrence_keys = NULL, password_hash = NULL
         WHERE id = v_first;
      END IF;
      RETURN v_first;
    END IF;
    INSERT INTO public.ticket_types ($new$;
  v_def text;
  v_found integer;
BEGIN
  v_def := pg_get_functiondef(c_sig::regprocedure);
  v_found := (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old);
  IF v_found <> 1 THEN
    RAISE EXCEPTION 'issue #3281 per stop keeps ticket shape mismatch: expected 1 match, found %', v_found;
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END;
$patch$;

SELECT pg_temp.issue_3281_per_stop_patch();
DROP FUNCTION pg_temp.issue_3281_per_stop_patch();

COMMIT;
