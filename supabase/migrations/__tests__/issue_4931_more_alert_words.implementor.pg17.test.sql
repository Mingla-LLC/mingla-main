-- MINGLA-INVARIANT: I-4931-WORDS-MOVED-UNCHANGED | issue #4931 | A database function that starts an alert hands over its outcome and details, and the message reads as it did when the function wrote the sentence itself.
-- issue #4931: the words of gigs, referrals, Locals, reviews, Community, listings, the website builder and
-- Mingla's own work alerts (20290321104931). The list below is what the functions queued before their
-- words moved, recorded by firing each one on made-up rows with short, long and empty details
-- (the team's alerts also cut a long line afterwards; those are left out here).
-- Run after the full chain on PostgreSQL 17, as supabase_admin. Everything is rolled back.
-- FAILS-ON-REVERT: a changed original fails MW-1; a function that writes its own sentence again, or
-- forgets a detail, fails MW-2 and MW-3.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '110s';
UPDATE cron.job SET active = false WHERE active;
CREATE FUNCTION pg_temp.ok(p boolean, m text) RETURNS void LANGUAGE plpgsql AS
$f$ BEGIN IF p IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', m; END IF; RAISE NOTICE 'ok %', m; END $f$;
CREATE FUNCTION pg_temp.u(l text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$ SELECT md5('4931-mw-' || l)::uuid $f$;

CREATE TEMP TABLE said (kind text, outcome text, details jsonb, title text, body text);
INSERT INTO said VALUES
  ('admin.application', 'creator', '{"name": "Ada"}', 'New Creator application', 'Ada'),
  ('admin.application', 'local', '{"name": "Ada"}', 'New Mingla Local application', 'Ada'),
  ('admin.application', 'local', '{"name": "ada_o"}', 'New Mingla Local application', 'ada_o'),
  ('admin.application', 'local_plain', '{}', 'New Mingla Local application', 'Open Admin to read it.'),
  ('admin.content_given', 'all', '{"content": "Detty December reel"}', 'Content for you', 'Detty December reel'),
  ('admin.content_ready', 'all', '{"content": "Detty December reel"}', 'Ready for your go', 'Detty December reel'),
  ('admin.dispute', 'brand', '{"amount": "£50", "brand": "Harmattan Club"}', 'Customer dispute: £50', 'Harmattan Club'),
  ('admin.dispute', 'brand_due', '{"amount": "JPY 0", "brand": "Harmattan Club", "date": "28 Dec"}', 'Customer dispute: JPY 0', 'Harmattan Club. Answer by 28 Dec'),
  ('admin.dispute', 'due', '{"amount": "£50", "date": "28 Dec"}', 'Customer dispute: £50', 'Answer by 28 Dec'),
  ('admin.dispute', 'due', '{"amount": "₦25,000", "date": "28 Dec"}', 'Customer dispute: ₦25,000', 'Answer by 28 Dec'),
  ('admin.dispute', 'due', '{"amount": "£1,234.56", "date": "28 Dec"}', 'Customer dispute: £1,234.56', 'Answer by 28 Dec'),
  ('admin.dispute', 'plain', '{"amount": "£50"}', 'Customer dispute: £50', 'Open Admin to answer it.'),
  ('admin.morning_summary', 'both', '{"cards": "1 card", "names": "O''Neil \"Club\"", "new hosts": "1 new host"}', 'Since yesterday', '1 card changed status. 1 new host: O''Neil "Club"'),
  ('admin.morning_summary', 'both', '{"cards": "1 card", "names": "Host 4, Host 3, Host 2 and more", "new hosts": "4 new hosts"}', 'Since yesterday', '1 card changed status. 4 new hosts: Host 4, Host 3, Host 2 and more'),
  ('admin.morning_summary', 'both', '{"cards": "3 cards", "names": "Host 5, Host 4, Host 3 and more", "new hosts": "5 new hosts"}', 'Since yesterday', '3 cards changed status. 5 new hosts: Host 5, Host 4, Host 3 and more'),
  ('admin.morning_summary', 'cards', '{"cards": "1 card", "new hosts": "0 new hosts"}', 'Since yesterday', '1 card changed status'),
  ('admin.morning_summary', 'cards', '{"cards": "2 cards", "new hosts": "0 new hosts"}', 'Since yesterday', '2 cards changed status'),
  ('admin.morning_summary', 'cards', '{"cards": "3 cards", "new hosts": "0 new hosts"}', 'Since yesterday', '3 cards changed status'),
  ('admin.morning_summary', 'hosts', '{"cards": "0 cards", "names": "O''Neil \"Club\"", "new hosts": "1 new host"}', 'Since yesterday', '1 new host: O''Neil "Club"'),
  ('admin.morning_summary', 'hosts', '{"cards": "0 cards", "names": "Host 3, Host 2, O''Neil \"Club\"", "new hosts": "3 new hosts"}', 'Since yesterday', '3 new hosts: Host 3, Host 2, O''Neil "Club"'),
  ('admin.morning_summary', 'hosts', '{"cards": "0 cards", "names": "Host 5, Host 4, Host 3 and more", "new hosts": "5 new hosts"}', 'Since yesterday', '5 new hosts: Host 5, Host 4, Host 3 and more'),
  ('admin.payout_stuck', 'balance', '{"brand": "Harmattan Club"}', 'A payout is blocked by the Paystack balance', 'Harmattan Club'),
  ('admin.payout_stuck', 'balance_plain', '{}', 'A payout is blocked by the Paystack balance', 'Open Admin to see it.'),
  ('admin.payout_stuck', 'bank', '{"brand": "Harmattan Club"}', 'A payout is waiting for the bank', 'Harmattan Club'),
  ('admin.payout_stuck', 'bank_plain', '{}', 'A payout is waiting for the bank', 'Open Admin to see it.'),
  ('admin.payout_stuck', 'code', '{"brand": "Harmattan Club"}', 'A payout is waiting for a code', 'Harmattan Club'),
  ('admin.payout_stuck', 'code_plain', '{}', 'A payout is waiting for a code', 'Open Admin to see it.'),
  ('admin.payout_stuck', 'failing', '{"brand": "Harmattan Club"}', 'A payout keeps failing', 'Harmattan Club'),
  ('admin.payout_stuck', 'failing_plain', '{}', 'A payout keeps failing', 'Open Admin to see it.'),
  ('admin.payout_stuck', 'float', '{"brand": "Harmattan Club"}', 'Paystack balance is too low for payouts', 'Harmattan Club'),
  ('admin.payout_stuck', 'float_plain', '{}', 'Paystack balance is too low for payouts', 'Open Admin to see it.'),
  ('admin.payout_stuck', 'other', '{"brand": "Harmattan Club"}', 'A payout needs a look', 'Harmattan Club'),
  ('admin.payout_stuck', 'other_plain', '{}', 'A payout needs a look', 'Open Admin to see it.'),
  ('admin.report', 'comment', '{"reason": "spam_or_scam"}', 'A community comment was reported', 'Reason: spam_or_scam'),
  ('admin.report', 'message', '{"reason": "spam"}', 'A message was reported', 'Reason: spam'),
  ('admin.report', 'message', '{"reason": "harassment"}', 'A message was reported', 'Reason: harassment'),
  ('admin.report', 'message', '{"reason": "inappropriate-content"}', 'A message was reported', 'Reason: inappropriate-content'),
  ('admin.report', 'person', '{"reason": "spam"}', 'Someone was reported', 'Reason: spam'),
  ('admin.report', 'person', '{"reason": "harassment"}', 'Someone was reported', 'Reason: harassment'),
  ('admin.report', 'person', '{"reason": "inappropriate-content"}', 'Someone was reported', 'Reason: inappropriate-content'),
  ('admin.report', 'post', '{"reason": "spam_or_scam"}', 'A community post was reported', 'Reason: spam_or_scam'),
  ('admin.service_down', 'all', '{"service": "unlisted-null"}', 'unlisted-null is failing', 'Platform health has the details.'),
  ('admin.ticket_given', 'all', '{"subject": "Payout question"}', 'Support request for you', 'Payout question'),
  ('admin.ticket_late', 'all', '{"subject": "Payout question"}', 'Support request is overdue', 'Payout question'),
  ('admin.venue_claim', 'all', '{"venue and city": "Lantern Room"}', 'Venue claim to review', 'Lantern Room'),
  ('business.community_answer', 'all', '{"post": "How do I refund?"}', 'Mingla answered your question', 'How do I refund?'),
  ('business.community_answer', 'all', '{"post": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lant"}', 'Mingla answered your question', 'Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lant'),
  ('business.community_new_reply', 'all', '{"post": "How do I refund?"}', 'New Community reply', 'Someone replied to "How do I refund?"'),
  ('business.community_new_reply', 'all', '{"post": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lant"}', 'New Community reply', 'Someone replied to "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lant"'),
  ('business.gig.accepted', 'all', '{}', 'Creator offer accepted', 'The creator accepted the terms. Plan the shoot next.'),
  ('business.gig.auto_approved', 'script', '{}', 'Script auto-approved', 'The review window ended and the script was locked automatically.'),
  ('business.gig.auto_approved', 'video', '{}', 'Video auto-approved', 'The review window ended and the creator video was approved automatically.'),
  ('business.gig.cancelled', 'creator', '{"amount": "£0", "creator": "Ada", "open again": ""}', 'Ada cancelled the gig', 'Your full refund of £0 has started.'),
  ('business.gig.cancelled', 'creator', '{"amount": "your payment", "creator": "Ada", "open again": ""}', 'Ada cancelled the gig', 'Your full refund of your payment has started.'),
  ('business.gig.cancelled', 'creator', '{"amount": " 0", "creator": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern", "open again": ""}', 'Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern cancelled the gig', 'Your full refund of  0 has started.'),
  ('business.gig.cancelled', 'host', '{"amount": "£0", "open again": ""}', 'Gig cancelled', '£0 is on its way back to your payment.'),
  ('business.gig.cancelled', 'host', '{"amount": " 25,000", "open again": ""}', 'Gig cancelled', ' 25,000 is on its way back to your payment.'),
  ('business.gig.cancelled', 'host', '{"amount": "Your refund", "open again": "Your gig is open again for other applicants."}', 'Gig cancelled', 'Your refund is on its way back to your payment. Your gig is open again for other applicants.'),
  ('business.gig.cancelled', 'upload', '{"open again": ""}', 'The video didn''t arrive in time', 'Your full refund has started.'),
  ('business.gig.cancelled', 'upload', '{"open again": "Your gig is open again for other applicants."}', 'The video didn''t arrive in time', 'Your full refund has started. Your gig is open again for other applicants.'),
  ('business.gig.counter', 'all', '{}', 'A creator sent a counter-offer', 'Review the creator’s price before the offer window closes.'),
  ('business.gig.declined_refunded', 'all', '{"open again": ""}', 'Creator offer closed', 'The offer was declined or expired and the eligible refund was recorded.'),
  ('business.gig.declined_refunded', 'all', '{"open again": "Your gig is open again for other applicants."}', 'Creator offer closed', 'The offer was declined or expired and the eligible refund was recorded. Your gig is open again for other applicants.'),
  ('business.gig.dispute', 'creator', '{"amount": "£19.99", "share": "0%"}', 'Dispute decided', 'Mingla decided: the creator gets the full fee.'),
  ('business.gig.dispute', 'creator', '{"amount": "₦25,000", "share": "0%"}', 'Dispute decided', 'Mingla decided: the creator gets the full fee.'),
  ('business.gig.dispute', 'creator', '{"amount": "the rest of the fee", "share": "0%"}', 'Dispute decided', 'Mingla decided: the creator gets the full fee.'),
  ('business.gig.dispute', 'refund', '{"amount": "₦0", "share": "100%"}', 'Dispute decided', 'Mingla decided: you get a full refund.'),
  ('business.gig.dispute', 'refund', '{"amount": "£0", "share": "100%"}', 'Dispute decided', 'Mingla decided: you get a full refund.'),
  ('business.gig.dispute', 'refund', '{"amount": "the rest of the fee", "share": "100%"}', 'Dispute decided', 'Mingla decided: you get a full refund.'),
  ('business.gig.dispute', 'split', '{"amount": "£15", "share": "25%"}', 'Dispute decided', 'Mingla decided: 25% back to you, the creator gets £15.'),
  ('business.gig.dispute', 'split', '{"amount": "£13.33", "share": "33.33%"}', 'Dispute decided', 'Mingla decided: 33.33% back to you, the creator gets £13.33.'),
  ('business.gig.dispute', 'split', '{"amount": "the rest of the fee", "share": "33.33%"}', 'Dispute decided', 'Mingla decided: 33.33% back to you, the creator gets the rest of the fee.'),
  ('business.gig.dispute', 'update', '{}', 'Gig dispute updated', 'The shared dispute timeline has a new update.'),
  ('business.gig.interest', 'all', '{"creator": "Ada", "gig": "Rooftop Sundown"}', 'A creator is interested', 'Ada sent a quote for Rooftop Sundown.'),
  ('business.gig.interest', 'all', '{"creator": "A verified creator", "gig": "Rooftop Sundown"}', 'A creator is interested', 'A verified creator sent a quote for Rooftop Sundown.'),
  ('business.gig.interest', 'all', '{"creator": "A verified creator", "gig": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern "}', 'A creator is interested', 'A verified creator sent a quote for Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern .'),
  ('business.gig.post_due_soon', 'all', '{"by when": "Mon Dec 28, 11:59 PM Lagos time"}', 'The creator''s posts are due soon', 'If they don''t post by Mon Dec 28, 11:59 PM Lagos time, you''re refunded in full automatically.'),
  ('business.gig.post_due_soon', 'all', '{"by when": "Tue Dec 29, 12:30 PM New York time"}', 'The creator''s posts are due soon', 'If they don''t post by Tue Dec 29, 12:30 PM New York time, you''re refunded in full automatically.'),
  ('business.gig.post_missed', 'closed', '{"open again": ""}', 'The creator missed the deadline', 'Nothing was charged.'),
  ('business.gig.post_missed', 'closed', '{"open again": "Your gig is open again for other applicants."}', 'The creator missed the deadline', 'Nothing was charged. Your gig is open again for other applicants.'),
  ('business.gig.post_missed', 'refunded', '{"open again": ""}', 'The creator didn''t post in time', 'Your full refund has started.'),
  ('business.gig.post_missed', 'refunded', '{"open again": "Your gig is open again for other applicants."}', 'The creator didn''t post in time', 'Your full refund has started. Your gig is open again for other applicants.'),
  ('business.gig.posts_live', 'all', '{}', 'Creator posts verified', 'The agreed posts are live and passed verification.'),
  ('business.gig.posts_submitted', 'all', '{}', 'The creator posted', 'Mingla''s team is checking the links. You''ll hear when they pass.'),
  ('business.gig.rate', 'all', '{}', 'Rate this creator', 'The day-30 check is complete. Share private feedback now.'),
  ('business.gig.script_ready', 'all', '{}', 'Creator script ready', 'Review the creator’s script. It will auto-lock after the review window.'),
  ('business.gig.shoot_confirmed', 'plain', '{}', 'Shoot time confirmed', 'Open the gig for the details.'),
  ('business.gig.shoot_confirmed', 'when', '{"shoot time": "Sat Dec 26, 7:00 PM Lagos time"}', 'Shoot time confirmed', 'Sat Dec 26, 7:00 PM Lagos time. Open the gig for the details.'),
  ('business.gig.shoot_confirmed', 'when', '{"shoot time": "Sat Dec 26, 1:30 PM New York time"}', 'Shoot time confirmed', 'Sat Dec 26, 1:30 PM New York time. Open the gig for the details.'),
  ('business.gig.video_ready', 'all', '{}', 'Creator video ready', 'Review the submitted video before its auto-approval deadline.'),
  ('business.listing_removed', 'all', '{"message": ""}', 'Your listing was removed', 'An admin removed your venue listing from Mingla.'),
  ('business.listing_removed', 'message', '{"message": "It has closed down."}', 'Your listing was removed', 'It has closed down.'),
  ('business.listing_removed', 'message', '{"message": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern"}', 'Your listing was removed', 'Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern'),
  ('business.local.review_posted', 'all', '{}', 'A Mingla Local review is live', 'An independent Local review was published for your claimed place. You can post one reply.'),
  ('business.meeting_point_due', 'all', '{"experience": "Lagos by boat", "guest": "Ada", "when": "Thu 26 Dec, 19:00"}', 'Lagos by boat', 'Send the meeting point to Ada for Thu 26 Dec, 19:00'),
  ('business.meeting_point_due', 'all', '{"experience": "Lagos by boat", "guest": "your guest", "when": "Thu 26 Dec, 19:00"}', 'Lagos by boat', 'Send the meeting point to your guest for Thu 26 Dec, 19:00'),
  ('business.meeting_point_due', 'all', '{"experience": "Your experience", "guest": "your guest", "when": "Thu 26 Dec, 19:00"}', 'Your experience', 'Send the meeting point to your guest for Thu 26 Dec, 19:00'),
  ('business.new_review', 'plain', '{}', 'New review', 'A new review came in.'),
  ('business.new_review', 'rated', '{"stars": "0"}', 'New review', '0★ — see what they said.'),
  ('business.new_review', 'rated', '{"stars": "3"}', 'New review', '3★ — see what they said.'),
  ('business.new_review', 'rated', '{"stars": "5"}', 'New review', '5★ — see what they said.'),
  ('business.referral.budget_80', 'all', '{"offer": "Friends of Harmattan"}', 'Referral budget is 80% used', 'Friends of Harmattan is close to its reward budget.'),
  ('business.referral.budget_80', 'all', '{"offer": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern "}', 'Referral budget is 80% used', 'Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern  is close to its reward budget.'),
  ('business.referral.budget_reached', 'all', '{"offer": "Friends of Harmattan"}', 'Referral budget reached', 'Friends of Harmattan has stopped earning new rewards.'),
  ('business.referral.budget_reached', 'all', '{"offer": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern "}', 'Referral budget reached', 'Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern  has stopped earning new rewards.'),
  ('business.referral.flagged', 'all', '{"reason": "cross rail"}', 'Referral needs attention', 'A referral was not credited because cross rail.'),
  ('business.referral.flagged', 'all', '{"reason": "self referral"}', 'Referral needs attention', 'A referral was not credited because self referral.'),
  ('business.referral.flagged', 'all', '{"reason": "member removed"}', 'Referral needs attention', 'A referral was not credited because member removed.'),
  ('business.referral.member_joined', 'all', '{"name": "Ada", "offer": "your referral offer"}', 'A promoter joined', 'Ada accepted your referral offer.'),
  ('business.referral.member_joined', 'all', '{"name": "Ada", "offer": "Friends of Harmattan"}', 'A promoter joined', 'Ada accepted Friends of Harmattan.'),
  ('business.referral.sale', 'all', '{"name": "Ada", "offer": "Friends of Harmattan"}', 'A referral made a sale', 'Ada earned a reward from Friends of Harmattan.'),
  ('business.site_admin_requested', 'all', '{"brand": "Harmattan Club", "name": "Ada", "step": "publish the website"}', 'Your team needs you on the website', 'Ada asked you to publish the website for Harmattan Club.'),
  ('business.site_admin_requested', 'all', '{"brand": "Harmattan Club", "name": "A teammate", "step": "change the website''s addresses"}', 'Your team needs you on the website', 'A teammate asked you to change the website''s addresses for Harmattan Club.'),
  ('business.site_admin_requested', 'all', '{"brand": "Harmattan Club", "name": "A teammate", "step": "restore an earlier version of the website"}', 'Your team needs you on the website', 'A teammate asked you to restore an earlier version of the website for Harmattan Club.'),
  ('business.site_domain', 'activated', '{"Mingla address": "your Mingla address", "address": "odd.example"}', 'Your website address is live', 'odd.example now opens your website.'),
  ('business.site_domain', 'activated', '{"Mingla address": "your Mingla address", "address": "blank.example"}', 'Your website address is live', 'blank.example now opens your website.'),
  ('business.site_domain', 'activated', '{"Mingla address": "long.mingla.example", "address": "a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example"}', 'Your website address is live', 'a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example now opens your website.'),
  ('business.site_domain', 'fallback', '{"Mingla address": "your Mingla address", "address": "odd.example"}', 'Your website moved back to your Mingla address', 'odd.example could not be reached for 7 days, so your website is back on your Mingla address. Fix the records, then make odd.example your main address again.'),
  ('business.site_domain', 'fallback', '{"Mingla address": "your Mingla address", "address": "blank.example"}', 'Your website moved back to your Mingla address', 'blank.example could not be reached for 7 days, so your website is back on your Mingla address. Fix the records, then make blank.example your main address again.'),
  ('business.site_domain', 'fallback', '{"Mingla address": "long.mingla.example", "address": "a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example"}', 'Your website moved back to your Mingla address', 'a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example could not be reached for 7 days, so your website is back on long.mingla.example. Fix the records, then make a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example your main address again.'),
  ('business.site_domain', 'misconfigured', '{"Mingla address": "your Mingla address", "address": "odd.example"}', 'Your website address needs attention', 'odd.example is not pointing at your website any more. Open Website, then Your addresses, in Mingla Business to see the records to fix.'),
  ('business.site_domain', 'misconfigured', '{"Mingla address": "your Mingla address", "address": "blank.example"}', 'Your website address needs attention', 'blank.example is not pointing at your website any more. Open Website, then Your addresses, in Mingla Business to see the records to fix.'),
  ('business.site_domain', 'misconfigured', '{"Mingla address": "long.mingla.example", "address": "a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example"}', 'Your website address needs attention', 'a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example is not pointing at your website any more. Open Website, then Your addresses, in Mingla Business to see the records to fix.'),
  ('business.site_domain', 'mx_missing', '{"Mingla address": "your Mingla address", "address": "odd.example"}', 'Your email records changed', 'Your email records changed for odd.example. We didn''t touch them, but check with your email provider.'),
  ('business.site_domain', 'mx_missing', '{"Mingla address": "your Mingla address", "address": "blank.example"}', 'Your email records changed', 'Your email records changed for blank.example. We didn''t touch them, but check with your email provider.'),
  ('business.site_domain', 'mx_missing', '{"Mingla address": "long.mingla.example", "address": "a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example"}', 'Your email records changed', 'Your email records changed for a-very-long-name-a-very-long-name-a-very-long-name-x.another-long-part-another-long-part-another-long-part-x.example. We didn''t touch them, but check with your email provider.'),
  ('business.site_plan_reminder', 'all', '{"brand": "Your brand", "step": "publish"}', 'Finish your website', 'Your brand: continue with Ari at publish.'),
  ('business.site_plan_reminder', 'all', '{"brand": "Harmattan Club", "step": "review your plan"}', 'Finish your website', 'Harmattan Club: continue with Ari at review your plan.'),
  ('business.site_plan_reminder', 'all', '{"brand": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern", "step": "what you will offer"}', 'Finish your website', 'Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern: continue with Ari at what you will offer.'),
  ('business.site_start_requested', 'all', '{"brand": "Harmattan Club", "name": "Ada"}', 'Your team wants a website', 'Ada asked you to start Harmattan Club''s website. Open Build your website on your Home to-do list.'),
  ('business.site_start_requested', 'all', '{"brand": "your brand", "name": "A teammate"}', 'Your team wants a website', 'A teammate asked you to start your brand''s website. Open Build your website on your Home to-do list.'),
  ('business.site_start_requested', 'all', '{"brand": "Harmattan Club", "name": "A teammate"}', 'Your team wants a website', 'A teammate asked you to start Harmattan Club''s website. Open Build your website on your Home to-do list.'),
  ('consumer.local.application_update', 'accepted', '{}', 'You’re now a Mingla Local', 'Your agreement is signed and your Local seat is active.'),
  ('consumer.local.application_update', 'agreement', '{}', 'Your Mingla Local agreement is ready', 'Review and sign the agreement in Mingla to activate your reserved Local seat.'),
  ('consumer.local.application_update', 'other', '{"status": "rejected"}', 'Mingla Local application updated', 'Your application is now rejected.'),
  ('consumer.local.application_update', 'other', '{"status": "waitlisted"}', 'Mingla Local application updated', 'Your application is now waitlisted.'),
  ('consumer.local.application_update', 'other', '{"status": "a new status"}', 'Mingla Local application updated', 'Your application is now a new status.'),
  ('consumer.local.changes_requested', 'all', '{}', 'Local review needs changes', 'Open this month’s review to see the quality checklist and resubmit once.'),
  ('consumer.local.paid', 'all', '{}', 'Mingla Local payment sent', 'This month’s payment is on its way to your connected payout account.'),
  ('consumer.local.pick_open', 'all', '{}', 'Choose this month’s Local place', 'Your independent place-pick window is open through the 7th.'),
  ('consumer.local.pick_reminder', 'all', '{}', 'Three days left to pick a place', 'Choose an eligible place by the 7th to keep this month active.'),
  ('consumer.local.published', 'all', '{}', 'Your Local review is live', 'Your independent review now appears on your profile and the place card.'),
  ('consumer.local.submit_reminder', 'all', '{}', 'Finish this month’s Local review', 'Submit your disclosed review before month end. A three-day grace period follows.'),
  ('consumer.referral.claim', 'all', '{}', 'Referral reward adjusted', 'A refund or dispute changed one of your referral rewards.'),
  ('consumer.referral.earned', 'all', '{"offer": "Friends of Harmattan"}', 'You earned a referral reward', 'Your eligible referral to Friends of Harmattan earned a reward.'),
  ('consumer.referral.earned', 'all', '{"offer": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern "}', 'You earned a referral reward', 'Your eligible referral to Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern  earned a reward.'),
  ('consumer.referral.paid', 'all', '{}', 'Referral payout sent', 'Your referral payout is on its way to your connected account.'),
  ('consumer.referral.payout_account_needed', 'all', '{}', 'Connect an account to get paid', 'Your referral reward is safe. Connect a payout account so Mingla can send it automatically.'),
  ('consumer.referral.voucher', 'all', '{}', 'You unlocked a referral voucher', 'Your referral voucher is ready for a future eligible order.'),
  ('creator.gig.cancelled', 'creator', '{}', 'You cancelled this gig', 'The host gets a full refund.'),
  ('creator.gig.cancelled', 'expired', '{}', 'This offer expired', 'You didn''t answer in time.'),
  ('creator.gig.cancelled', 'host', '{"amount": "₦0"}', 'The host cancelled this gig', 'You keep ₦0 for the work so far.'),
  ('creator.gig.cancelled', 'host', '{"amount": " 0.01"}', 'The host cancelled this gig', 'You keep  0.01 for the work so far.'),
  ('creator.gig.cancelled', 'host', '{"amount": "your share"}', 'The host cancelled this gig', 'You keep your share for the work so far.'),
  ('creator.gig.cancelled', 'upload', '{}', 'This gig was cancelled', 'The video wasn''t uploaded by the deadline, so the host was refunded.'),
  ('creator.gig.counter_answered', 'accepted', '{}', 'Your counter-offer was accepted', 'Review the updated offer.'),
  ('creator.gig.counter_answered', 'accepted_price', '{}', 'Your counter-offer was accepted', 'The host accepted your price. Review the updated offer.'),
  ('creator.gig.counter_answered', 'declined', '{}', 'Your counter-offer was declined', 'The original offer still stands until it expires.'),
  ('creator.gig.dispute', 'creator', '{"amount": "£19.99", "share": "0%"}', 'Dispute decided', 'Mingla decided: you get the full fee.'),
  ('creator.gig.dispute', 'creator', '{"amount": "₦25,000", "share": "0%"}', 'Dispute decided', 'Mingla decided: you get the full fee.'),
  ('creator.gig.dispute', 'creator', '{"amount": "the rest of the fee", "share": "0%"}', 'Dispute decided', 'Mingla decided: you get the full fee.'),
  ('creator.gig.dispute', 'refund', '{"amount": "₦0", "share": "100%"}', 'Dispute decided', 'Mingla decided: the host gets a full refund.'),
  ('creator.gig.dispute', 'refund', '{"amount": "£0", "share": "100%"}', 'Dispute decided', 'Mingla decided: the host gets a full refund.'),
  ('creator.gig.dispute', 'refund', '{"amount": "the rest of the fee", "share": "100%"}', 'Dispute decided', 'Mingla decided: the host gets a full refund.'),
  ('creator.gig.dispute', 'split', '{"amount": "£15", "share": "25%"}', 'Dispute decided', 'Mingla decided: 25% back to the host, you get £15.'),
  ('creator.gig.dispute', 'split', '{"amount": "£13.33", "share": "33.33%"}', 'Dispute decided', 'Mingla decided: 33.33% back to the host, you get £13.33.'),
  ('creator.gig.dispute', 'split', '{"amount": "the rest of the fee", "share": "33.33%"}', 'Dispute decided', 'Mingla decided: 33.33% back to the host, you get the rest of the fee.'),
  ('creator.gig.dispute', 'update', '{}', 'Gig dispute updated', 'The shared dispute timeline has a new update.'),
  ('creator.gig.fix_requested', 'all', '{}', 'Technical fix requested', 'The host requested an allowed sound or picture correction.'),
  ('creator.gig.match', 'all', '{}', 'New creator gigs near you', 'New briefs match your city. Open Creator to review them.'),
  ('creator.gig.offer', 'all', '{}', 'You have a creator offer', 'A host sent terms. Review and respond within 48 hours.'),
  ('creator.gig.offer_cancelled', 'all', '{}', 'The host cancelled this offer', 'Nothing more to do. You can keep applying to other gigs.'),
  ('creator.gig.offer_expiring', 'all', '{}', 'Creator offer expires soon', 'Review this offer before its 48-hour response window closes.'),
  ('creator.gig.post_missed', 'closed', '{}', 'This gig was closed', 'The deadline passed.'),
  ('creator.gig.post_missed', 'refunded', '{}', 'This gig was cancelled', 'The posts weren''t added by the deadline, so the host was refunded.'),
  ('creator.gig.post_reminder', 'all', '{"by when": "Mon Dec 28, 11:59 PM Lagos time"}', 'Post your video by Mon Dec 28, 11:59 PM Lagos time', 'Add your live links in Mingla before then, or the gig is cancelled and the host is refunded.'),
  ('creator.gig.post_reminder', 'all', '{"by when": "Tue Dec 29, 12:30 PM New York time"}', 'Post your video by Tue Dec 29, 12:30 PM New York time', 'Add your live links in Mingla before then, or the gig is cancelled and the host is refunded.'),
  ('creator.gig.posts_failed', 'plain', '{}', 'Post check needs a fix', 'One or more agreed post checks failed. Open the contract to see the exact reason.'),
  ('creator.gig.posts_failed', 'plain', '{"reason": ""}', 'Post check needs a fix', 'One or more agreed post checks failed. Open the contract to see the exact reason.'),
  ('creator.gig.posts_failed', 'reason', '{"reason": "the tag is missing"}', 'Post check needs a fix', 'One of your posts needs a fix: the tag is missing'),
  ('creator.gig.posts_failed', 'reason', '{"reason": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern "}', 'Post check needs a fix', 'One of your posts needs a fix: Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern '),
  ('creator.gig.rate', 'all', '{}', 'Rate this host', 'The day-30 check is complete. Share private feedback now.'),
  ('creator.gig.released', 'all', '{}', 'Creator fee released', 'Your gig fee is on its way to your payout account.'),
  ('creator.gig.script_locked', 'due', '{"by when": "Sat Dec 26, 12:00 AM Lagos time"}', 'Script locked', 'The agreed script is locked. Film and upload by Sat Dec 26, 12:00 AM Lagos time.'),
  ('creator.gig.script_locked', 'due', '{"by when": "Sun Dec 27, 12:30 PM New York time"}', 'Script locked', 'The agreed script is locked. Film and upload by Sun Dec 27, 12:30 PM New York time.'),
  ('creator.gig.script_locked', 'plain', '{}', 'Script locked', 'The agreed script is locked. Film and upload before the agreed due date.'),
  ('creator.gig.shoot_confirmed', 'plain', '{}', 'Shoot time confirmed', 'Open the gig for the details.'),
  ('creator.gig.shoot_confirmed', 'when', '{"shoot time": "Sat Dec 26, 7:00 PM Lagos time"}', 'Shoot time confirmed', 'Sat Dec 26, 7:00 PM Lagos time. Open the gig for the details.'),
  ('creator.gig.shoot_confirmed', 'when', '{"shoot time": "Sat Dec 26, 1:30 PM New York time"}', 'Shoot time confirmed', 'Sat Dec 26, 1:30 PM New York time. Open the gig for the details.'),
  ('creator.gig.video_approved', 'all', '{"by when": "the post-by date"}', 'Your video is approved', 'Post it by the post-by date and add the links in Mingla.'),
  ('creator.gig.video_approved', 'all', '{"by when": "Mon Dec 28, 11:59 PM Lagos time"}', 'Your video is approved', 'Post it by Mon Dec 28, 11:59 PM Lagos time and add the links in Mingla.'),
  ('creator.gig.video_approved', 'all', '{"by when": "Tue Dec 29, 12:30 PM New York time"}', 'Your video is approved', 'Post it by Tue Dec 29, 12:30 PM New York time and add the links in Mingla.'),
  ('creator.referral.paid', 'all', '{}', 'Referral payout sent', 'Your referral payout is on its way to your connected account.'),
  ('creator.referral.payout_failed', 'all', '{}', 'Referral payout needs attention', 'Mingla could not complete a referral payout. Check your payout account.'),
  ('creator.referral.reversed', 'all', '{}', 'Referral reward adjusted', 'A refund or dispute changed one of your referral rewards.'),
  ('creator.referral.sale', 'all', '{"offer": "Friends of Harmattan"}', 'You earned a referral reward', 'Your eligible referral to Friends of Harmattan earned a reward.'),
  ('creator.referral.sale', 'all', '{"offer": "Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern "}', 'You earned a referral reward', 'Your eligible referral to Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern Rooftop Sundown at the Lantern  earned a reward.'),
  ('creator.referral.tier_up', 'all', '{"rate": "10.0000000000000000%", "sales": "1"}', 'Your referral rate went up', 'You reached 1 sales and unlocked a 10.0000000000000000% reward rate.'),
  ('creator.referral.tier_up', 'all', '{"rate": "12.5000000000000000%", "sales": "1"}', 'Your referral rate went up', 'You reached 1 sales and unlocked a 12.5000000000000000% reward rate.'),
  ('creator.verify.state', 'declined', '{}', 'Creator verification updated', 'Your Creator application wasn’t approved. Open Creator setup to see why.'),
  ('creator.verify.state', 'needs_more', '{}', 'Creator verification updated', 'Mingla needs a little more from you. Open Creator setup to see what.'),
  ('creator.verify.state', 'other', '{}', 'Creator verification updated', 'Finish the remaining Creator setup steps.'),
  ('creator.verify.state', 'review', '{}', 'Creator verification updated', 'Mingla is reviewing your Creator profile.'),
  ('creator.verify.state', 'suspended', '{}', 'Creator verification updated', 'Your Creator profile is paused. Open Creator setup for details.'),
  ('creator.verify.state', 'verified', '{}', 'Creator verification updated', 'You’re a Mingla Creator. Hosts can now hire you.');

DO $w$
DECLARE r record; v jsonb;
BEGIN
  FOR r IN SELECT * FROM said LOOP
    v := public.push_words_v1(r.kind, r.outcome, r.details);
    PERFORM pg_temp.ok(v = jsonb_build_object('title', r.title, 'body', r.body, 'words', jsonb_build_object('outcome', r.outcome, 'details', r.details)),
      format('MW-1 %s %s: %s', r.kind, r.outcome, v));
  END LOOP;
END $w$;
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.push_alerts a, jsonb_array_elements(a.originals) o WHERE a.id IN (SELECT kind FROM said) AND o ? 'title'
  AND NOT EXISTS (SELECT 1 FROM said s WHERE s.kind = a.id AND s.outcome = o->>'outcome')), 'MW-1 every outcome of these alerts has a recorded sentence');

-- The real functions, on real rows: one from each group.
SET LOCAL session_replication_role = replica;
UPDATE public.push_moments SET enabled = true, enabled_at = '2020-01-01';
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
INSERT INTO auth.users (id, email, aud, role, email_confirmed_at) SELECT pg_temp.u(l), 'mw-' || l || '@example.test', 'authenticated', 'authenticated', now() FROM unnest(ARRAY['host','mate','creator','staff']) l;
INSERT INTO public.profiles (id, display_name) VALUES (pg_temp.u('host'), 'Tunde'), (pg_temp.u('mate'), 'Ada'), (pg_temp.u('creator'), 'Bisi'), (pg_temp.u('staff'), 'Sam') ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name;
INSERT INTO public.creator_accounts (id, email) SELECT pg_temp.u(l), 'mw-' || l || '@example.test' FROM unnest(ARRAY['host','mate','creator','staff']) l ON CONFLICT DO NOTHING;
INSERT INTO public.admin_users (email, role, status, accepted_at) VALUES ('mw-staff@example.test', 'owner', 'active', now());
INSERT INTO public.brands (id, account_id, name, slug, default_timezone, place_pool_id) VALUES (pg_temp.u('brand'), pg_temp.u('host'), 'Harmattan Club', 'mw-harmattan', 'Africa/Lagos', pg_temp.u('place'));
INSERT INTO public.brand_team_members (brand_id, user_id, role, invited_at, accepted_at) VALUES
  (pg_temp.u('brand'), pg_temp.u('host'), 'brand_owner', now(), now()), (pg_temp.u('brand'), pg_temp.u('mate'), 'event_manager', now(), now());
SET LOCAL session_replication_role = origin;
CREATE FUNCTION pg_temp.be(p uuid) RETURNS void LANGUAGE sql AS
$f$ SELECT set_config('request.jwt.claim.sub', COALESCE(p::text, ''), true); SELECT set_config('request.jwt.claims', CASE WHEN p IS NULL THEN '' ELSE json_build_object('sub', p, 'role', 'authenticated')::text END, true) $f$;
DELETE FROM public.notification_outbox;

-- A trigger function is fired from a table with the real table's columns, and no rules of its own.
DO $f$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['referral_members','creator_profiles','local_applications','support_tickets','place_reviews','gig_events'] LOOP
    EXECUTE format('CREATE TEMP TABLE %I AS SELECT * FROM public.%I WITH NO DATA', t, t); END LOOP; END $f$;
CREATE TRIGGER a AFTER UPDATE ON pg_temp.referral_members FOR EACH ROW EXECUTE FUNCTION public.issue_3872_referral_member_notice();
CREATE TRIGGER a AFTER UPDATE ON pg_temp.creator_profiles FOR EACH ROW EXECUTE FUNCTION public.issue_3872_creator_verification_notice();
CREATE TRIGGER a AFTER UPDATE ON pg_temp.local_applications FOR EACH ROW EXECUTE FUNCTION public.issue_3872_local_application_notice();
CREATE TRIGGER a AFTER INSERT ON pg_temp.support_tickets FOR EACH ROW EXECUTE FUNCTION public.staff_ticket_given_v1();
CREATE TRIGGER a AFTER INSERT ON pg_temp.gig_events FOR EACH ROW EXECUTE FUNCTION public.issue_3872_gig_event_notice();
-- Rows these functions read. Only the columns they read are filled, so the other rules of these tables rest.
DO $f$ DECLARE t text; r record; BEGIN
  FOREACH t IN ARRAY ARRAY['gigs','gig_contracts','gig_terms_versions','community_posts','venue_listings','place_pool','brand_sites','brand_site_hosts','brand_site_entitlements'] LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', t);
    FOR r IN SELECT conname FROM pg_constraint WHERE conrelid = ('public.' || t)::regclass AND contype IN ('c', 'f') LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', t, r.conname); END LOOP;
    FOR r IN SELECT attname FROM pg_attribute a WHERE attrelid = ('public.' || t)::regclass AND attnum > 0 AND NOT attisdropped AND attnotnull AND attgenerated = '' AND attidentity = ''
        AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)) LOOP
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP NOT NULL', t, r.attname); END LOOP;
  END LOOP; END $f$;
INSERT INTO public.gigs (id, brand_id, title_public, currency, slots, status) VALUES (pg_temp.u('gig'), pg_temp.u('brand'), 'Rooftop Sundown', 'NGN', 5, 'open');
INSERT INTO public.gig_terms_versions (contract_id, version, currency, fee_minor) VALUES (pg_temp.u('contract'), 1, 'NGN', 2500000);
INSERT INTO public.gig_contracts (id, gig_id, brand_id, creator_account_id, current_terms_version, state) VALUES (pg_temp.u('contract'), pg_temp.u('gig'), pg_temp.u('brand'), pg_temp.u('creator'), 1, 'cancelled');
INSERT INTO public.community_posts (id, author_user_id, kind, title, body, review_state) VALUES (pg_temp.u('post'), pg_temp.u('host'), 'question', 'How do I refund?', 'x', 'published');
INSERT INTO public.place_pool (id, name) VALUES (pg_temp.u('place'), 'Lantern Room');
INSERT INTO public.venue_listings (id, brand_id, place_pool_id, claim_status, name, slug) VALUES (pg_temp.u('listing'), pg_temp.u('brand'), pg_temp.u('place'), 'verified', 'Lantern Room', 'mw-lantern');
INSERT INTO public.brand_sites (id, brand_id, status, created_by) VALUES (pg_temp.u('site'), pg_temp.u('brand'), 'draft', pg_temp.u('host'));
INSERT INTO public.brand_site_hosts (id, site_id, hostname, kind, status) VALUES (pg_temp.u('address'), pg_temp.u('site'), 'harmattan.example', 'custom', 'active');

-- Gigs, referrals, Creators, Locals.
INSERT INTO pg_temp.gig_events (id, contract_id, at, actor, kind, data) VALUES (pg_temp.u('ev1'), pg_temp.u('contract'), now(), 'system', 'refund_recorded', '{"branch": "creator_after_accept", "refund_minor": 2500000}');
INSERT INTO pg_temp.referral_members (id, brand_id, status, display_name) VALUES (pg_temp.u('member'), pg_temp.u('brand'), 'invited', 'Ada');
UPDATE pg_temp.referral_members SET status = 'active';
INSERT INTO pg_temp.creator_profiles (creator_account_id, display_name, verification, verification_reasons, updated_at) VALUES (pg_temp.u('creator'), 'Bisi', 'none', '{}', now());
UPDATE pg_temp.creator_profiles SET verification = 'verified';
INSERT INTO pg_temp.local_applications (id, user_id, status) VALUES (pg_temp.u('application'), pg_temp.u('mate'), 'submitted');
UPDATE pg_temp.local_applications SET status = 'shortlisted';
-- Community, a removed listing, the website, the Mingla team.
SELECT pg_temp.be(pg_temp.u('staff'));
SELECT public.issue_3720_admin_question_action(pg_temp.u('post'), 'answer', 'Here is how');
SELECT public.admin_soft_delete_listing(pg_temp.u('place'), 'closed', 'It has closed down.');
SELECT public.brand_site_domain_notify(pg_temp.u('address'), 'misconfigured', 'st');
SELECT pg_temp.be(NULL);
INSERT INTO pg_temp.support_tickets (id, subject, assigned_staff_id) VALUES (pg_temp.u('ticket'), 'Payout question', pg_temp.u('staff'));
SELECT pg_temp.be(pg_temp.u('staff'));

CREATE TEMP TABLE queued AS
SELECT DISTINCT ON (kind) * FROM (SELECT COALESCE(payload->'legacy'->>'type', payload->>'type', category_key) AS kind, COALESCE(payload->'legacy', payload) AS message FROM public.notification_outbox) x ORDER BY kind, message->>'title';
SELECT pg_temp.ok(count(*) = 1 AND min(message->>'title') = w.title AND min(message->>'body') = w.body, 'MW-2 ' || w.kind || ' reads as before')
  FROM (VALUES
    ('business.gig.cancelled', 'The creator cancelled the gig', 'Your full refund of ₦25,000 has started. Your gig is open again for other applicants.'),
    ('creator.gig.cancelled', 'You cancelled this gig', 'The host gets a full refund.'),
    ('business.referral.member_joined', 'A promoter joined', 'Ada accepted your referral offer.'),
    ('creator.verify.state', 'Creator verification updated', 'You’re a Mingla Creator. Hosts can now hire you.'),
    ('consumer.local.application_update', 'Mingla Local application updated', 'Your application is now shortlisted.'),
    ('business.community_answer', 'Mingla answered your question', 'How do I refund?'),
    ('business.listing_removed', 'Your listing was removed', 'It has closed down.'),
    ('business.site_domain', 'Your website address needs attention', 'harmattan.example is not pointing at your website any more. Open Website, then Your addresses, in Mingla Business to see the records to fix.'),
    ('admin.ticket_given', 'Support request for you', 'Payout question')) w(kind, title, body)
  LEFT JOIN queued q USING (kind) GROUP BY w.kind, w.title, w.body;

-- What the page saves reaches the message, with the same details, and "Original words" brings them back.
CREATE FUNCTION pg_temp.save(k text, w jsonb) RETURNS jsonb LANGUAGE sql AS
$f$ SELECT public.admin_push_alert_save_v1(k, (SELECT revision FROM public.push_alerts WHERE id = k), jsonb_build_object('words', w)) $f$;
DO $w$
DECLARE q record; o text; d jsonb; v jsonb; v_title text; v_body text;
BEGIN
  FOR q IN SELECT * FROM queued WHERE kind IN (SELECT kind FROM said) LOOP
    o := q.message->'words'->>'outcome'; d := q.message->'words'->'details';
    PERFORM pg_temp.ok(o IS NOT NULL AND d IS NOT NULL, format('MW-3 %s says which outcome it is, and its details', q.kind));
    SELECT x->>'title', x->>'body' INTO v_title, v_body FROM public.push_alerts a, jsonb_array_elements(a.originals) x WHERE a.id = q.kind AND x->>'outcome' = o;
    PERFORM pg_temp.save(q.kind, jsonb_build_object(o, jsonb_build_object('title', 'Edited', 'body', 'Now: ' || v_title || '. ' || v_body)));
    v := public.push_alert_rule_v1(q.kind, o);
    PERFORM pg_temp.ok(v->>'title' = 'Edited' AND private.push_fill_v1(v->>'body', d) = 'Now: ' || (q.message->>'title') || '. ' || (q.message->>'body'), format('MW-3 %s is sent in the edited words: %s', q.kind, v));
    PERFORM pg_temp.save(q.kind, jsonb_build_object(o, NULL));
    v := public.push_alert_rule_v1(q.kind, o);
    PERFORM pg_temp.ok(NOT v ?| ARRAY['title', 'body', 'needs_words'], format('MW-3 %s has its original words back: %s', q.kind, v));
  END LOOP;
END $w$;
SELECT pg_temp.ok((SELECT count(*) FROM public.push_alerts WHERE edits <> '{}') = 0, 'MW-3 nothing stays edited');

-- What the words were made from is for the push. The bell row never keeps it.
SET LOCAL session_replication_role = replica;
UPDATE public.push_moments SET enabled = false WHERE moment = 'listing_removed';
UPDATE public.place_pool SET deleted_at = NULL WHERE id = pg_temp.u('place');
UPDATE public.venue_listings SET claim_status = 'verified' WHERE id = pg_temp.u('listing');
SET LOCAL session_replication_role = origin;
SELECT public.admin_soft_delete_listing(pg_temp.u('place'), 'closed', NULL);
SELECT pg_temp.ok(count(*) > 0 AND NOT bool_or(data ? 'words'), 'MW-4 the listing row has no words in its data') FROM public.notifications WHERE type = 'listing_removed' AND brand_id = pg_temp.u('brand');

-- Only the wrappers and the ones nobody rewords write a sentence themselves.
SELECT pg_temp.ok((SELECT array_agg(proname::text ORDER BY proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    AND prosrc ~ '(issue_3872_enqueue_gig_notice|issue_3872_enqueue_brand_referral_notice|staff_moment_tell_v1)\s*\(')
  = ARRAY['issue_3872_say_brand_referral_notice', 'issue_3872_say_gig_notice', 'sms_reply_record_v1', 'staff_beside_email_v1', 'staff_card_message_v1', 'staff_creator_reply_v1', 'staff_moment_say_v1', 'staff_ticket_note_v1'], 'MW-5 every other alert names its outcome');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r, unnest(ARRAY['push_words_v1', 'issue_3872_say_gig_notice', 'issue_3872_say_brand_referral_notice', 'staff_moment_say_v1']) f
  WHERE has_function_privilege(r, ('public.' || f)::regproc, 'EXECUTE')), 'MW-5 nobody outside the database can call the new helpers');
ROLLBACK;
