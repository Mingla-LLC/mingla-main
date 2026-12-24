import { CalendarInput } from "@mingla/calendar-web";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { communicationsErrorMessage } from "../../lib/communicationsErrors";
import {
  CalendarClock,
  ChevronDown,
  FilePlus,
  FileText,
  ListChecks,
  Lock,
  Monitor,
  MoreHorizontal,
  Save,
  Send,
  Smartphone,
} from "lucide-react";
import { supabase } from "../../lib/supabase";
import minglaEmailWordmark from "../../../../packages/brand-assets/mingla-wordmark-email.png";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../../context/ToastContext";
import { useAuth } from "../../context/AuthContext";
import { Badge } from "../ui/Badge";
import { isFullAdmin } from "../../lib/access";
import { formatRelativeTime } from "../../lib/formatters";
import { EmailBlogPostPicker } from "./EmailBlogPostPicker";
import { ADMIN_EMAIL_SENDER } from "../../lib/adminEmailSender";
import { EmailBodyEditor } from "./EmailBodyEditor";
import { BlogPostSnapshot } from "./BlogPostSnapshot";
import { escapeHtml, sanitizeLocalRichText } from "./richText";
import {
  audienceFor,
  audienceSummary,
  groupBreakdown,
  isRecipientChosen,
  leadTargetFromHash,
  leadsSendError,
} from "../../lib/emailAudience";
import { getLead } from "../../services/leadsService";
import { getPeopleFacets } from "../../services/peopleService";
import {
  clearLegacySavedGroups,
  filterChips,
  listFromHash,
  peopleFilterFromHash,
  readLegacySavedGroups,
  recipientFromHash,
} from "../../lib/peopleFilter";
import {
  audienceErrorMessage,
  audienceRequest,
  definitionChips,
  listRowLines,
  needsCountTick,
  pickerCount,
  whenWords,
} from "../../lib/audienceModel";
import { resolveRestoredSelection } from "../../lib/emailDraftAudience";
import { addListPeople, archiveAudience, archiveList, listAudiences, rebuildList, saveAudience } from "../../services/audienceService";
import { AudienceRow } from "./AudienceRow";
import { AudiencePicker, useDismiss } from "./AudiencePicker";
import { AddFilterMenu } from "./AddFilterMenu";
import { PlaySheet } from "./PlaySheet";
import { ListSheet } from "./ListSheet";
import { FromSelect } from "./FromSelect";
// #4959 Admin texts: the channel switch, the text editor and preview, who texts go out as, the text count line.
import { ChannelSwitch } from "./ChannelSwitch";
import { clearSendKey, sendKeyFor } from "../../lib/textSendKey";
import { SendsAsChip } from "./SendsAsChip";
import { TextEditor, TextMeter } from "./TextEditor";
import { TextPreview } from "./TextPreview";
import { TextCountLine } from "./TextReachPopover";
import {
  costLine,
  countryName,
  heldWords,
  previewText,
  startsWithBrand,
  textBlocker,
  textConfirmFields,
  textErrorMessage,
  textLeftOutLines,
  textTicks,
  unsupportedTokens,
  usdTotal,
} from "../../lib/textMessage";
import {
  DRAFT_STATUS_LABELS,
  canEditDraft,
  clearRecoveryCopy,
  composerStateFromDraft,
  draftAuthorLabel,
  draftErrorMessage,
  draftFingerprint,
  draftPayload,
  hasDraftContent,
  isDraftConflict,
  legacyDraftPayload,
  legacyDraftToMigrate,
  markLegacyDraftMigrated,
  readRecoveryCopy,
  writeRecoveryCopy,
} from "../../lib/emailDrafts";
import {
  deleteEmailDraft,
  getEmailDraft,
  listEmailDrafts,
  saveEmailDraft,
} from "../../services/emailDraftsService";
import {
  appendEmailBlogPost,
  emailBlogPostValidationError,
  refreshEmailBlogPostSnapshots,
  swapEmailBlogPost,
} from "../../lib/emailBlogPostBlocks";

const TOKENS = [
  { value: "{first_name}", label: "First name", example: "Maya" },
  { value: "{display_name}", label: "Display name", example: "Maya Okafor" },
  { value: "{username}", label: "Username", example: "mayaexplores" },
  { value: "{country}", label: "Country", example: "Nigeria" },
  { value: "{language}", label: "Language", example: "English" },
  { value: "{joined_date}", label: "Joined date", example: "15 Jan 2026" },
];

const SAMPLE_VALUES = Object.fromEntries(TOKENS.map((token) => [token.value, token.example]));
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
// #4255: a saved draft autosaves this long after the last change.
const AUTOSAVE_MS = 2500;

function browserStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function blockId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
}

function defaultDocument() {
  return [{
    id: blockId(),
    type: "rich_text",
    html: "<p>Hi {first_name},</p><p>Write your update here.</p>",
  }];
}

function replacePreviewTokens(value) {
  return Object.entries(SAMPLE_VALUES).reduce((current, [token, replacement]) => (
    current.split(token).join(replacement)
  ), value || "").split("{name}").join("Maya");
}

function plainTextFromDocument(documentValue) {
  return documentValue.map((block) => {
    if (block.type === "divider") return "────────";
    if (block.type === "image") return block.alt;
    if (block.type === "blog_post") return block.snapshot?.title || "Blog post";
    const node = document.createElement("div");
    node.innerHTML = block.html;
    return node.textContent || "";
  }).filter(Boolean).join("\n\n");
}

function FilterSelect({ label, value, onChange, children }) {
  return (
    <label className="min-w-0">
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">
        {label}
      </span>
      <span className="relative block">
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-9 w-full appearance-none rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 pr-8 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand-500)] focus:ring-2 focus:ring-[var(--color-brand-100)]"
        >
          {children}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-[var(--color-text-tertiary)]" />
      </span>
    </label>
  );
}

function LocalEmailPreview({ subject, documentValue, sender }) {
  return (
    <div className="min-h-full bg-[#f4f1ed] px-3 py-5 sm:px-5">
      <div className="mx-auto max-w-[600px] overflow-hidden rounded-2xl border border-[#e7dfd6] bg-white shadow-sm">
        <div className="flex items-center justify-center border-b border-[#efe9e2] bg-white px-6 py-6">
          <img
            src={minglaEmailWordmark}
            alt="Mingla"
            className="h-8 w-[90px] object-contain"
          />
        </div>
        <div className="px-6 py-7 text-[#2d2926]">
          <h1 className="mb-5 text-[22px] font-bold leading-tight">{replacePreviewTokens(subject) || "Your Mingla update"}</h1>
          {documentValue.map((block) => {
            if (block.type === "divider") {
              return <hr key={block.id} className="my-6 border-0 border-t border-[#e6e0d9]" />;
            }
            if (block.type === "image") {
              const image = <img src={block.url} alt={block.alt || "Image description required"} className="my-5 h-auto w-full rounded-xl" />;
              let safeLink = "";
              try {
                const parsed = new URL(block.link || "");
                if (parsed.protocol === "https:") safeLink = parsed.toString();
              } catch {
                safeLink = "";
              }
              return safeLink ? <a key={block.id} href={safeLink}>{image}</a> : <div key={block.id}>{image}</div>;
            }
            if (block.type === "blog_post") return <BlogPostSnapshot key={block.id} block={block} preview />;
            return (
              <div
                key={block.id}
                className="email-local-preview text-[15px] leading-7 [&_a]:text-[#c4471a] [&_a]:underline [&_h2]:mb-3 [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-bold [&_li]:ml-5 [&_ol]:list-decimal [&_p]:mb-4 [&_ul]:list-disc"
                dangerouslySetInnerHTML={{ __html: sanitizeLocalRichText(replacePreviewTokens(block.html)) }}
              />
            );
          })}
        </div>
        <div className="border-t border-[#efe9e2] px-6 py-5 text-xs leading-5 text-[#756e68]">
          <p>You’re receiving this email from Mingla.</p>
          {/* #4959: the footer follows the chosen From (Mingla until one is chosen). */}
          <p><a className="underline" href="#unsubscribe">Unsubscribe</a> · {sender?.from_name || ADMIN_EMAIL_SENDER.name}, {sender?.from_email || ADMIN_EMAIL_SENDER.address}</p>
        </div>
      </div>
    </div>
  );
}

// #4383: `editingCampaign` ({ id, subject, document, scheduled_for, timezone })
// opens a scheduled email to change its words only. Who gets it and when are
// not editable here (the Email screen's Scheduled list changes the time; a
// new audience means cancel and write a new email). Save sends the same
// document checks as a new campaign, through update_scheduled_campaign.
// #4419: `initialDraft` (a draft-shaped { subject, document, audience }) opens a
// new email prefilled from a sent one ("Duplicate as new"). Its audience is
// read through composerStateFromDraft like any draft. Nothing else changes.
/** #4959 §5.4 — the text part of the review: counts, cost, senders, the text as Maya, when, and the one tick. */
function TextReview({ estimate, body, scheduled, ticked, onTick, audienceLabel }) {
  const fmt = (n) => Number(n || 0).toLocaleString("en-US");
  const lines = textLeftOutLines(estimate);
  const ticks = textTicks(estimate);
  const held = (estimate?.by_country || []).filter((c) => Number(c.held) > 0);
  const firstRoute = estimate?.by_country?.[0]?.route || "termii";
  return (
    <div className="space-y-3" data-text-review>
      <div className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--gray-200)] bg-[var(--gray-50)] p-4 sm:grid-cols-3">
        <div><p className="text-xs text-[var(--color-text-tertiary)]">Matched</p><p className="mt-1 font-semibold">{fmt(estimate?.matched)}</p></div>
        <div><p className="text-xs text-[var(--color-text-tertiary)]">Can be texted</p><p className="mt-1 font-semibold">{fmt(estimate?.can_text)}</p></div>
        <div><p className="text-xs text-[var(--color-text-tertiary)]">Held until 8 AM in Nigeria</p><p className="mt-1 font-semibold text-[var(--color-warning-700)]">{fmt(estimate?.held)}</p></div>
        {lines.map((line) => (
          <div key={line.key}><p className="text-xs text-[var(--color-text-tertiary)]">{line.label}</p><p className="mt-1 font-semibold">{fmt(line.count)}</p></div>
        ))}
        <div className="col-span-2 sm:col-span-3"><p className="text-xs text-[var(--color-text-tertiary)]">Audience</p><p className="mt-1 font-medium">{audienceLabel}</p></div>
      </div>
      <div>
        <p className="text-xs text-[var(--color-text-tertiary)]">Cost</p>
        <p className="font-medium">{costLine(estimate?.cost)} · about {usdTotal(estimate?.cost)} in all</p>
        <p className="text-xs text-[var(--color-text-tertiary)]">Prices from the SMS price book, {estimate?.cost?.quoted_at ? new Date(estimate.cost.quoted_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "today"}. {Number(estimate?.max_segments || 1) > 1 ? `${estimate.max_segments} texts each.` : "1 text each."}</p>
      </div>
      <div>
        <p className="text-xs text-[var(--color-text-tertiary)]">Sends as</p>
        {(estimate?.sends_as || []).map((row) => (
          <p key={row.country} className="text-[13px]">{countryName(row.country)} · “{row.sender}” via {row.via} · {row.opt_out === "stop" ? "Reply STOP" : "opt-out link"} · {fmt(row.people)}</p>
        ))}
      </div>
      <div>
        <p className="text-xs text-[var(--color-text-tertiary)]">The text, as Maya</p>
        <div className="mt-1 max-w-[78%] whitespace-pre-wrap break-words rounded-[18px] bg-[var(--gray-100)] px-3 py-2 text-[15px] leading-[1.35]">{previewText(body, firstRoute)}</div>
      </div>
      <div>
        <p className="text-xs text-[var(--color-text-tertiary)]">When</p>
        <p className="font-medium">
          {scheduled || "Now"}
          {!scheduled && held.length ? `; ${fmt(estimate?.held)} ${Number(estimate?.held) === 1 ? "person is" : "people are"} held and go ${held.map((c) => heldWords(c)).filter(Boolean).join(", ")}` : ""}
          {scheduled ? ". Texts to Nigeria due between 8 PM and 8 AM there wait until 8 AM." : ""}
        </p>
      </div>
      {ticks.needed && (
        <label className="flex items-start gap-2.5 text-sm" data-text-tick>
          <input type="checkbox" className="mt-0.5 h-[18px] w-[18px]" checked={ticked} onChange={(e) => onTick(e.target.checked)} />
          <span>{ticks.label}</span>
        </label>
      )}
    </div>
  );
}

export function EmailComposer({ callEdgeFunction, providerConfigured, onSessionExpired, openTemplateManager = false, editingCampaign = null, onEditingDone = null, initialDraft = null }) {
  const { addToast } = useToast();
  const { access, session } = useAuth();
  const myUserId = session?.user?.id || null;
  const myEmail = access?.email || session?.user?.email || "";
  const isAdmin = isFullAdmin(access);
  // #4255 — the shared draft open in the composer (null: not saved yet).
  const [draft, setDraft] = useState(null);
  const [savedFingerprint, setSavedFingerprint] = useState(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const [draftError, setDraftError] = useState(null);
  const [draftConflict, setDraftConflict] = useState(false);
  const [drafts, setDrafts] = useState([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [draftsError, setDraftsError] = useState(null);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [pendingDraftDeleteId, setPendingDraftDeleteId] = useState("");
  const [discardPrompt, setDiscardPrompt] = useState(null);
  const draftSavingRef = useRef(false);
  // #4452 A1.5: #/email?leads=<selection> or ?lead=<lead> opens a leads audience.
  const [leadTarget, setLeadTarget] = useState(() => (editingCampaign || initialDraft ? null : leadTargetFromHash(typeof window !== "undefined" ? window.location.hash : "")));
  const [leadError, setLeadError] = useState(null);
  // #4959 §8.9: #/email?people=<filter> (People's "Email these N people") opens with that filter (mode people,
  // so the count equals People); #/email?recipient=<email> ("Email this person") opens with that person locked in;
  // #/email?list=<id>&revision=<n> (People's upload, "Add … and continue to send") opens with THAT list as the
  // audience, so list rules apply and the count equals the upload review's "will receive".
  const [handOff] = useState(() => {
    if (editingCampaign || initialDraft || typeof window === "undefined") return { people: null, recipient: null, list: null };
    const hash = window.location.hash;
    return { people: peopleFilterFromHash(hash), recipient: recipientFromHash(hash), list: listFromHash(hash) };
  });
  // #4959 §8.10: nothing is chosen by default ("Choose audience").
  const [selection, setSelection] = useState(() => (handOff.list
    ? { type: "list", id: handOff.list.id, revision: handOff.list.revision, name: "", kind: "list" }
    : handOff.people ? { type: "people", filter: handOff.people } : null));
  const [chips, setChips] = useState([]);
  const [audienceNote, setAudienceNote] = useState(null);
  // #4959: a list whose new people are still being added (progress { done, total }), and its error.
  const [listAdding, setListAdding] = useState(null);
  const [listAddError, setListAddError] = useState(null);
  const [audiences, setAudiences] = useState(null);
  const [audiencesLoading, setAudiencesLoading] = useState(false);
  const [audiencesError, setAudiencesError] = useState(null);
  const [counts, setCounts] = useState(null);
  const [countsError, setCountsError] = useState(false);
  const [everyoneCount, setEveryoneCount] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [facets, setFacets] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [fromKey, setFromKey] = useState("mingla");
  const [fromOption, setFromOption] = useState(null);
  const [countTicked, setCountTicked] = useState(false);
  const [legacyGroups, setLegacyGroups] = useState(() => {
    try {
      if (globalThis.sessionStorage?.getItem("mingla_admin_groups_banner_hidden")) return [];
    } catch {
      // No session storage: show the banner.
    }
    return readLegacySavedGroups(browserStorage());
  });
  const [movingGroups, setMovingGroups] = useState(false);
  const [metadata, setMetadata] = useState({ countries: [], languages: [], cities: [], brands: [] });
  const [estimate, setEstimate] = useState(null);
  const [estimating, setEstimating] = useState(false);
  const [estimateError, setEstimateError] = useState(false);
  const [estimateAttempt, setEstimateAttempt] = useState(0);
  const [subject, setSubject] = useState(() => editingCampaign?.subject ?? "");
  const [documentValue, setDocumentValue] = useState(() => (Array.isArray(editingCampaign?.document) && editingCampaign.document.length ? editingCampaign.document : defaultDocument()));
  const [savingEdits, setSavingEdits] = useState(false);
  const [previewMode, setPreviewMode] = useState("desktop");
  const [serverPreview, setServerPreview] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [scheduleMode, setScheduleMode] = useState("now");
  const [scheduledLocal, setScheduledLocal] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [templates, setTemplates] = useState([]);
  const [templateManagerOpen, setTemplateManagerOpen] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [templateSaving, setTemplateSaving] = useState(false);
  const [pendingTemplateDeleteId, setPendingTemplateDeleteId] = useState("");
  const [blogPickerBlockId, setBlogPickerBlockId] = useState(null);
  const [unavailableBlogPostIds, setUnavailableBlogPostIds] = useState(() => new Set());
  // #4959 Admin texts (spec §5.3): Email / Text / Both, the text, and its server estimate (text_estimate).
  const [channel, setChannel] = useState("email");
  const [textBody, setTextBody] = useState("");
  const [textOnlyWithoutEmail, setTextOnlyWithoutEmail] = useState(false);
  const [textEstimate, setTextEstimate] = useState(null);
  const [textEstimating, setTextEstimating] = useState(false);
  const [textEstimateError, setTextEstimateError] = useState(null);
  const [textAttempt, setTextAttempt] = useState(0);
  const [textTicked, setTextTicked] = useState(false);
  const [previewTab, setPreviewTab] = useState("email");
  const [headerSlot, setHeaderSlot] = useState(null);
  const [moreOpen, setMoreOpen] = useState(false);
  // #4959 §5.1: below 1280 wide the preview is a drawer opened from the footer.
  const [previewOpen, setPreviewOpen] = useState(false);
  // #4959 D5: one key per reviewed text send; a double click or a retried request returns the same campaign.
  const [sendKey, setSendKey] = useState(null);
  // #4959 D1: the From choice is a chip on row 2; its popover holds the full FromSelect (kept mounted, so the sender
  // options load and the chosen sender is known even while the popover is closed).
  const [fromOpen, setFromOpen] = useState(false);
  const fromPopoverRef = useRef(null);
  useDismiss(fromOpen, () => setFromOpen(false), fromPopoverRef, "email-from-chip");
  const subjectRef = useRef(null);
  const bodyEditorRef = useRef(null);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const leadsMode = leadTarget?.mode === "leads" || leadTarget?.mode === "lead_reply";
  const usesText = channel !== "email";
  const usesEmail = channel !== "text";
  // What admin-send-email receives: a Leads audience (#4452), else the chosen audience with its added filters.
  const audience = useMemo(
    () => (leadsMode ? audienceFor(leadTarget.mode, null, null, leadTarget) : audienceRequest(selection, chips)),
    [chips, leadTarget, leadsMode, selection],
  );
  const blogPostIdsKey = useMemo(() => [...new Set(documentValue.filter((block) => block.type === "blog_post").map((block) => block.postId))].sort().join(","), [documentValue]);

  // #4452: a reply's chip names the lead (read through the Leads gate).
  const replyLeadId = leadTarget?.mode === "lead_reply" ? leadTarget.leadId : null;
  useEffect(() => {
    if (!replyLeadId) return undefined;
    let cancelled = false;
    getLead(replyLeadId)
      .then((data) => { if (!cancelled) setLeadTarget((t) => (t && t.leadId === replyLeadId ? { ...t, name: data?.lead?.name || data?.lead?.email || "" } : t)); })
      .catch(() => { if (!cancelled) setLeadError({ key: "lead_not_found", message: "This lead could not be read. Go back to Leads and try again." }); });
    return () => { cancelled = true; };
  }, [replyLeadId]);

  /** Change audience: a leads audience clears to "Choose audience". */
  const clearLeadAudience = useCallback(() => {
    setLeadTarget(null);
    setLeadError(null);
    setSelection(null);
    setChips([]);
  }, []);

  useEffect(() => {
    if (!openTemplateManager) return undefined;
    const timer = setTimeout(() => setTemplateManagerOpen(true), 0);
    return () => clearTimeout(timer);
  }, [openTemplateManager]);

  const currentPayload = useMemo(() => draftPayload({
    subject,
    documentValue,
    selection,
    chips,
    fromKey,
    status: draft?.status || "draft",
    channel,
    textBody,
  }), [channel, chips, documentValue, draft?.status, fromKey, selection, subject, textBody]);
  const currentFingerprint = useMemo(() => draftFingerprint(currentPayload), [currentPayload]);
  const draftDirty = savedFingerprint !== currentFingerprint &&
    (draft !== null || hasDraftContent({ subject, document: documentValue, audience: { text_body: textBody } }));
  const draftEditable = canEditDraft(draft, { userId: myUserId, isAdmin }) === true;

  // #4959 §8.10: a restored audience comes back only through composerStateFromDraft: nothing chosen, one person,
  // People's filter, or a saved audience / list by id (counted again; no tick carried over).
  const applyComposerState = useCallback((state) => {
    setSelection(state.selection || null);
    setChips(Array.isArray(state.chips) ? state.chips : []);
    setAudienceNote(state.note || null);
    setFromKey(state.fromKey || "mingla");
    setCountTicked(false);
    setSubject(state.subject || "");
    setDocumentValue(state.document?.length ? state.document : defaultDocument());
    // #4959: a text or "Both" draft opens on its channel with its text.
    setChannel(state.channel || "email");
    setTextBody(state.textBody || "");
    setTextTicked(false);
  }, []);

  // Open a stored draft in the composer. Its fingerprint is what "saved" means.
  const openDraft = useCallback((row) => {
    const state = composerStateFromDraft(row);
    applyComposerState(state);
    setDraft(row);
    setDraftConflict(false);
    setDraftError(null);
    setSavedFingerprint(draftFingerprint(draftPayload({
      subject: state.subject,
      documentValue: state.document?.length ? state.document : defaultDocument(),
      selection: state.selection,
      chips: state.chips,
      fromKey: state.fromKey || "mingla",
      status: row.status,
      channel: state.channel || "email",
      textBody: state.textBody || "",
    })));
  }, [applyComposerState]);

  const refreshDrafts = useCallback(async () => {
    setDraftsLoading(true);
    setDraftsError(null);
    try {
      setDrafts(await listEmailDrafts());
    } catch (error) {
      setDraftsError(error.message || "Drafts could not be loaded.");
    } finally {
      setDraftsLoading(false);
    }
  }, []);

  // First load: move this browser's old local draft to the server once, else
  // restore an unsaved crash-recovery copy, then load the team's drafts.
  useEffect(() => {
    let cancelled = false;
    const storage = browserStorage();
    async function start() {
      // #4383: editing a scheduled email never pulls in a draft or a recovery copy.
      // #4419: "Duplicate as new" opens with the sent email's words. Its
      // audience goes through the same host-default guard as every draft.
      if (initialDraft && !editingCampaign) {
        applyComposerState(composerStateFromDraft(initialDraft));
        if (!cancelled) await refreshDrafts();
        return;
      }
      if (editingCampaign) return;
      const legacy = legacyDraftToMigrate(storage);
      if (legacy) {
        try {
          const row = await saveEmailDraft({ id: null, ...legacyDraftPayload(legacy) });
          if (cancelled) return;
          markLegacyDraftMigrated(storage);
          openDraft(row);
          addToast({ variant: "success", title: "Your saved draft is now shared", description: "Find it under Drafts. Your team can read it too." });
        } catch (error) {
          if (cancelled) return;
          // Nothing is lost: the local copy stays and opens as before.
          applyComposerState(composerStateFromDraft(legacy));
          addToast({ variant: "error", title: "Your saved draft couldn't be shared yet", description: draftErrorMessage(error) });
        }
      } else {
        const recovery = readRecoveryCopy(storage);
        if (recovery) {
          applyComposerState(composerStateFromDraft(recovery));
          if (recovery.draftId) {
            try {
              const row = await getEmailDraft(recovery.draftId);
              if (cancelled) return;
              if (row) {
                setDraft(row);
                if (row.revision !== recovery.revision) setDraftConflict(true);
              }
            } catch {
              // The list load below shows the error if the server is unreachable.
            }
          }
        }
      }
      if (!cancelled) await refreshDrafts();
    }
    void start();
    return () => { cancelled = true; };
    // Runs once per composer mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Crash recovery: only an unsaved change is kept in this browser.
  useEffect(() => {
    // #4383: a scheduled email being edited is not a draft; keep no copy.
    if (editingCampaign) return undefined;
    const storage = browserStorage();
    const timer = setTimeout(() => {
      if (!draftDirty) {
        clearRecoveryCopy(storage);
        return;
      }
      writeRecoveryCopy(storage, {
        draftId: draft?.id,
        revision: draft?.revision,
        subject,
        documentValue,
        selection,
        chips,
        fromKey,
        channel,
        textBody,
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [channel, chips, documentValue, draft?.id, draft?.revision, draftDirty, editingCampaign, fromKey, selection, subject, textBody]);

  const saveDraft = useCallback(async ({ status, asCopy = false, quiet = false } = {}) => {
    if (draftSavingRef.current) return null;
    const nextStatus = status || draft?.status || "draft";
    const payload = { ...currentPayload, status: nextStatus };
    const creating = asCopy || !draft || !draftEditable;
    draftSavingRef.current = true;
    setDraftSaving(true);
    setDraftError(null);
    try {
      const row = await saveEmailDraft({
        id: creating ? null : draft.id,
        revision: creating ? null : draft.revision,
        ...payload,
      });
      setDraft(row);
      setDraftConflict(false);
      setSavedFingerprint(draftFingerprint(payload));
      clearRecoveryCopy(browserStorage());
      setDrafts((current) => [row, ...current.filter((item) => item.id !== row.id)]);
      if (!quiet) {
        addToast({
          variant: "success",
          title: nextStatus === "ready_for_review" ? "Marked ready for review" : creating && draft ? "Saved as your copy" : "Draft saved",
        });
      }
      return row;
    } catch (error) {
      if (isDraftConflict(error)) setDraftConflict(true);
      setDraftError(draftErrorMessage(error));
      if (!quiet) addToast({ variant: "error", title: "Draft not saved", description: draftErrorMessage(error) });
      return null;
    } finally {
      draftSavingRef.current = false;
      setDraftSaving(false);
    }
  }, [addToast, currentPayload, draft, draftEditable]);

  // Autosave a draft that is already shared, a moment after the last change.
  useEffect(() => {
    if (!draft || !draftEditable || !draftDirty || draftConflict || sending) return undefined;
    const timer = setTimeout(() => { void saveDraft({ quiet: true }); }, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [draft, draftConflict, draftDirty, draftEditable, saveDraft, sending]);

  function startNewEmail() {
    setDraft(null);
    setSavedFingerprint(null);
    setDraftConflict(false);
    setDraftError(null);
    setSubject("");
    setDocumentValue(defaultDocument());
    setTextBody("");
    setTextTicked(false);
    setLeadTarget(null);
    setSelection(null);
    setChips([]);
    setAudienceNote(null);
    setFromKey("mingla");
    setCountTicked(false);
    setScheduleMode("now");
    setScheduledLocal("");
    clearRecoveryCopy(browserStorage());
  }

  // Leaving unsaved work: save it when we may, otherwise ask first.
  async function leaveCurrentEmail(next) {
    if (!draftDirty) {
      next();
      return;
    }
    if (draft && draftEditable && !draftConflict) {
      const saved = await saveDraft({ quiet: true });
      if (saved) {
        next();
        return;
      }
    }
    setDiscardPrompt(() => next);
  }

  async function reloadLatestDraft() {
    if (!draft) return;
    try {
      const row = await getEmailDraft(draft.id);
      if (!row) {
        setDraft(null);
        setSavedFingerprint(null);
        setDraftConflict(false);
        setDraftError("This draft was deleted. Save yours as a new draft.");
        return;
      }
      openDraft(row);
      clearRecoveryCopy(browserStorage());
    } catch (error) {
      setDraftError(draftErrorMessage(error));
    }
  }

  async function removeDraft(row) {
    try {
      await deleteEmailDraft(row.id);
      setDrafts((current) => current.filter((item) => item.id !== row.id));
      setPendingDraftDeleteId("");
      if (draft?.id === row.id) {
        setDraft(null);
        setSavedFingerprint(null);
      }
      addToast({ variant: "success", title: "Draft deleted" });
    } catch (error) {
      addToast({ variant: "error", title: "Could not delete draft", description: draftErrorMessage(error) });
    }
  }

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      callEdgeFunction({ action: "metadata" }).catch(() => ({ countries: [], languages: [], cities: [], brands: [] })),
      // #4959: "*" so a template's channel (email or text) comes too once the column exists.
      supabase.from("email_templates").select("*").order("name"),
    ]).then(([meta, templateResult]) => {
      if (cancelled) return;
      if (!meta?._noProvider) {
        setMetadata({
          countries: meta.countries || [],
          languages: meta.languages || [],
          cities: meta.cities || [],
          brands: meta.brands || [],
        });
      }
      setTemplates(templateResult.data || []);
    });
    return () => { cancelled = true; };
  }, [callEdgeFunction]);

  useEffect(() => {
    if (!blogPostIdsKey) return undefined;
    let cancelled = false;
    const ids = blogPostIdsKey.split(",");
    callEdgeFunction({ action: "blog_posts", ids })
      .then((result) => {
        if (cancelled) return;
        const posts = result.posts || [];
        const available = new Map(posts.map((post) => [post.postId, post.available]));
        setDocumentValue((current) => refreshEmailBlogPostSnapshots(current, posts).document);
        setUnavailableBlogPostIds(new Set(ids.filter((id) => available.get(id) !== true)));
      })
      .catch((error) => {
        if (error?.name === "SessionExpiredError") onSessionExpired?.();
      });
    return () => { cancelled = true; };
    // Snapshot changes do not change this key, so this runs once per restored,
    // loaded, added or swapped set of blog references.
  }, [blogPostIdsKey, callEdgeFunction, onSessionExpired]);

  // #4959 §8.9: "Email this person" (#/email?recipient=<email>) locks that person in as the audience, through the
  // existing search_recipients match (it says when they can't be emailed, and why).
  useEffect(() => {
    if (!handOff.recipient) return undefined;
    let cancelled = false;
    callEdgeFunction({ action: "search_recipients", term: handOff.recipient })
      .then((result) => {
        if (cancelled) return;
        const wanted = handOff.recipient.toLowerCase();
        const found = (result.recipients || []).find((r) => String(r.email || "").toLowerCase() === wanted) || (result.recipients || [])[0];
        if (found) setSelection({ type: "person", recipient: found });
        else setAudienceNote("That person isn't in People. Choose an audience.");
      })
      .catch((error) => { if (error?.name === "SessionExpiredError") onSessionExpired?.(); });
    return () => { cancelled = true; };
  }, [callEdgeFunction, handOff.recipient, onSessionExpired]);

  // #4959: plays, saved audiences and lists (read by every teammate).
  const loadAudiences = useCallback(async () => {
    setAudiencesLoading(true);
    setAudiencesError(null);
    try {
      const data = await listAudiences({ includeArchived: isAdmin });
      setAudiences(data);
      return data;
    } catch (error) {
      setAudiencesError(error.message || "Couldn't load audiences.");
      return null;
    } finally {
      setAudiencesLoading(false);
    }
  }, [isAdmin]);
  useEffect(() => {
    if (editingCampaign) return undefined;
    const timer = setTimeout(() => { void loadAudiences(); }, 0);
    return () => clearTimeout(timer);
  }, [editingCampaign, loadAudiences]);

  // A list handed over in the address takes its name and current revision once the lists load; a list that is
  // gone or archived clears the choice and says so (never a silent wrong audience).
  useEffect(() => {
    if (!handOff.list || !audiences) return;
    if (selection?.type !== "list" || selection.id !== handOff.list.id || selection.name) return;
    const found = (audiences.lists || []).find((l) => l.id === handOff.list.id && !l.archived_at);
    const timer = setTimeout(() => {
      if (!found) {
        setSelection(null);
        setAudienceNote("That list isn't available any more. Pick an audience.");
        return;
      }
      setSelection((current) => (current?.type === "list" && current.id === found.id
        ? { ...current, revision: found.revision, name: found.name }
        : current));
    }, 0);
    return () => clearTimeout(timer);
  }, [audiences, handOff.list, selection]);

  // The picker's numbers: one audience_counts call, and Everyone's count, each time the picker opens.
  const loadCounts = useCallback(() => {
    setCountsError(false);
    callEdgeFunction({ action: "audience_counts" })
      .then((result) => setCounts(result?.counts || {}))
      .catch((error) => {
        if (error?.name === "SessionExpiredError") onSessionExpired?.();
        setCountsError(true);
      });
  }, [callEdgeFunction, onSessionExpired]);
  useEffect(() => {
    if (!pickerOpen) return undefined;
    let cancelled = false;
    const timer = setTimeout(loadCounts, 0);
    if (everyoneCount === null) {
      callEdgeFunction({ action: "estimate", audience: { mode: "everyone" } })
        // The picker shows how many each audience matches (as every other item); will-receive is the summary's.
        .then((result) => { if (!cancelled && !result?._noProvider) setEveryoneCount(Number(result?.matched ?? 0)); })
        .catch(() => { if (!cancelled) setEveryoneCount(undefined); });
    }
    return () => { cancelled = true; clearTimeout(timer); };
    // Counted when the picker opens; Everyone once per composer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerOpen]);

  // A chosen play, audience or list shows the picker's number on its button, so the counts load for it too
  // (a restored draft, a sheet that just saved one) even before the picker is opened.
  const needsCounts = (selection?.type === "saved" || selection?.type === "list") && counts === null && !countsError;
  useEffect(() => {
    if (!needsCounts) return undefined;
    const timer = setTimeout(loadCounts, 0);
    return () => clearTimeout(timer);
  }, [loadCounts, needsCounts]);

  // People's facet counts for "+ Add filter" (admins: the facet function is admin-only; others get values only).
  useEffect(() => {
    if (!isAdmin || facets || (!addOpen && !sheet)) return undefined;
    let cancelled = false;
    getPeopleFacets({}).then((result) => { if (!cancelled) setFacets(result.facets || {}); }).catch(() => {});
    return () => { cancelled = true; };
  }, [addOpen, facets, isAdmin, sheet]);

  // A draft's saved audience or list comes back by id: look it up among today's live ones (archived: a note).
  useEffect(() => {
    if (!audiences || !selection || (selection.type !== "saved" && selection.type !== "list") || selection.revision) return undefined;
    const timer = setTimeout(() => {
      const resolved = resolveRestoredSelection(selection, audiences);
      setSelection(resolved.selection);
      if (resolved.note) {
        setAudienceNote(resolved.note);
        setChips([]);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [audiences, selection]);

  // The one count for the row: 400 ms after the last change; a newer change cancels the older answer.
  const audienceKey = JSON.stringify(audience);
  useEffect(() => {
    let cancelled = false;
    const waiting = !audience || ((selection?.type === "saved" || selection?.type === "list") && !selection.revision)
      || (selection?.type === "person" && !isRecipientChosen(selection.recipient));
    const timer = setTimeout(() => {
      setEstimateError(false);
      if (waiting) {
        setEstimate(null);
        setEstimating(false);
        return;
      }
      setEstimating(true);
      callEdgeFunction({ action: "estimate", audience })
        .then((result) => {
          if (!cancelled && !result?._noProvider) setEstimate(result);
        })
        .catch((error) => {
          if (error?.name === "SessionExpiredError") onSessionExpired?.();
          if (cancelled) return;
          setEstimate(null);
          if (error?.message === "audience_changed") {
            void audienceChanged();
            return;
          }
          if (error?.message === "audience_not_found") {
            setSelection(null);
            setChips([]);
            setAudienceNote("This draft's audience was archived. Pick another.");
            return;
          }
          const leads = leadsSendError(error);
          if (leads) setLeadError(leads);
          else setEstimateError(true);
        })
        .finally(() => { if (!cancelled) setEstimating(false); });
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
    // audienceKey stands for `audience` (a new object each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audienceKey, callEdgeFunction, estimateAttempt, onSessionExpired]);

  // #4959 Admin texts: the text count (who can be texted, left out, held, cost), 600 ms after the last change to
  // the audience or the words. Until the text starts with "Mingla:" the count runs on "Mingla:" alone (the reach is
  // the same; the meter and cost wait for real words). Texts never go to Leads or one person.
  const textOff = leadsMode || selection?.type === "person";
  const textBodyReady = startsWithBrand(textBody) && unsupportedTokens(textBody).length === 0 && textBody.trim().length <= 1000;
  const textBodyForCount = textBodyReady ? textBody.trim() : "Mingla:";
  useEffect(() => {
    if (!usesText) return undefined;
    let cancelled = false;
    const waiting = !audience || textOff || ((selection?.type === "saved" || selection?.type === "list") && !selection.revision);
    const timer = setTimeout(() => {
      setTextEstimateError(null);
      if (waiting) {
        setTextEstimate(null);
        setTextEstimating(false);
        return;
      }
      setTextEstimating(true);
      callEdgeFunction({
        action: "text_estimate",
        audience,
        textBody: textBodyForCount,
        channel,
        textOnlyWithoutEmail: channel === "both" && textOnlyWithoutEmail,
      })
        .then((result) => { if (!cancelled) setTextEstimate(result); })
        .catch((error) => {
          if (error?.name === "SessionExpiredError") onSessionExpired?.();
          if (cancelled) return;
          setTextEstimate(null);
          if (error?.message === "audience_changed") {
            void audienceChanged();
            return;
          }
          setTextEstimateError(error);
        })
        .finally(() => { if (!cancelled) setTextEstimating(false); });
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
    // audienceKey stands for `audience` (a new object each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audienceKey, callEdgeFunction, channel, onSessionExpired, textAttempt, textBodyForCount, textOff, textOnlyWithoutEmail, usesText]);

  // #4959 §5.2: the draft actions sit on the page's header row (EmailPage's slot); elsewhere they stay on the card.
  // The slot comes and goes with the tab (Write has it, Templates does not), so it is looked up again each time.
  useEffect(() => {
    if (editingCampaign) return undefined;
    const timer = setTimeout(() => setHeaderSlot(document.getElementById("email-header-actions")), 0);
    return () => clearTimeout(timer);
  }, [editingCampaign, openTemplateManager]);

  function changeChannel(next) {
    setChannel(next);
    setCountTicked(false);
    setTextTicked(false);
    setPreviewTab(next === "text" ? "text" : "email");
  }

  // Someone changed the chosen play, audience or list: read it again, say so, count again, clear the tick.
  async function audienceChanged() {
    const data = await loadAudiences();
    if (!data || !selection) return;
    const pool = selection.type === "list" ? data.lists : data.audiences;
    const fresh = (pool || []).find((item) => item.id === selection.id && !item.archived_at);
    setCountTicked(false);
    if (!fresh) {
      setSelection(null);
      setChips([]);
      setAudienceNote("This draft's audience was archived. Pick another.");
      return;
    }
    const who = fresh.updated_by_name || fresh.built_by_name || "Someone";
    const when = whenWords(formatRelativeTime(fresh.updated_at || fresh.built_at));
    setAudienceNote(`${who} changed this ${selection.type === "list" ? "list" : fresh.kind === "play" ? "play" : "audience"} ${when}. Counts are updated.`);
    setSelection({ ...selection, revision: fresh.revision, name: fresh.name });
  }

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      setPreviewLoading(true);
      callEdgeFunction({ action: "preview", subject, document: documentValue, fromKey })
        .then((result) => {
          if (!cancelled && result?.html) setServerPreview(result.html);
        })
        .catch(() => {
          if (!cancelled) setServerPreview("");
        })
        .finally(() => { if (!cancelled) setPreviewLoading(false); });
    }, 500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [callEdgeFunction, documentValue, fromKey, subject]);

  // #4452 §5.7: the body's block edits, formatting, links and body tokens live in
  // EmailBodyEditor; the subject keeps its own token menu here.
  function insertToken(token) {
    const input = subjectRef.current;
    const start = input?.selectionStart ?? subject.length;
    const end = input?.selectionEnd ?? subject.length;
    setSubject(`${subject.slice(0, start)}${token}${subject.slice(end)}`);
    requestAnimationFrame(() => input?.focus());
  }

  function chooseBlogPost(post) {
    setDocumentValue((current) => {
      if (blogPickerBlockId) return swapEmailBlogPost(current, blogPickerBlockId, post);
      if (current.filter((block) => block.type === "blog_post").length >= 3) {
        addToast({ variant: "error", title: "Use up to 3 blog posts per email" });
        return current;
      }
      return appendEmailBlogPost(current, post, blockId());
    });
    setBlogPickerBlockId(null);
  }

  async function uploadAsset(file) {
    if (!file) return;
    if (!IMAGE_TYPES.has(file.type)) {
      addToast({ variant: "error", title: "Use PNG, JPEG, WebP, or GIF" });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      addToast({ variant: "error", title: "Images must be 5 MiB or smaller" });
      return;
    }
    setUploading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Your admin session expired");
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
      const path = `${user.id}/${Date.now()}-${blockId()}-${safeName}`;
      const { error } = await supabase.storage.from("admin-email-assets").upload(path, file, {
        cacheControl: "31536000",
        contentType: file.type,
        upsert: false,
      });
      if (error) throw error;
      const { data } = supabase.storage.from("admin-email-assets").getPublicUrl(path);
      setDocumentValue((current) => [...current, {
        id: blockId(),
        type: "image",
        url: data.publicUrl,
        alt: "",
        link: "",
      }]);
    } catch (error) {
      addToast({ variant: "error", title: "Upload failed", description: error.message });
    } finally {
      setUploading(false);
    }
  }

  function loadTemplate(templateId) {
    const template = templates.find((item) => item.id === templateId);
    if (!template) return;
    // #4959 D14: a text template fills the text.
    if (template.channel === "text") {
      setTextBody(String(template.body || ""));
      setTextTicked(false);
      return;
    }
    setSubject(template.subject || "");
    const templateBlocks = Array.isArray(template.body_document)
      ? template.body_document
      : template.body_document?.version === 1 && Array.isArray(template.body_document.blocks)
        ? template.body_document.blocks
        : null;
    setDocumentValue(templateBlocks?.length
      ? templateBlocks.map((block) => ({
        ...block,
        id: block.id || blockId(),
        ...(block.type === "rich_text" ? { html: sanitizeLocalRichText(block.html) } : {}),
      }))
      : [{ id: blockId(), type: "rich_text", html: `<p>${escapeHtml(String(template.body || "")).replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>")}</p>` }]);
  }

  async function saveTemplate() {
    if (!templateName.trim()) {
      addToast({ variant: "error", title: "Add a template name" });
      return;
    }
    const textTemplate = channel === "text";
    if (textTemplate ? !textBody.trim() : (!subject.trim() || !plainTextFromDocument(documentValue).trim())) {
      addToast({ variant: "error", title: textTemplate ? "Write the text first" : "Add a subject and email body first" });
      return;
    }
    setTemplateSaving(true);
    const payload = textTemplate
      ? { name: templateName.trim(), subject: "", body: textBody.trim(), body_document: null, channel: "text" }
      : {
        name: templateName.trim(),
        subject: subject.trim(),
        body: plainTextFromDocument(documentValue),
        body_document: { version: 1, blocks: documentValue },
      };
    try {
      const query = editingTemplateId
        ? supabase.from("email_templates").update(payload).eq("id", editingTemplateId)
        : supabase.from("email_templates").insert(payload);
      const { data, error } = await query.select("*").single();
      if (error) throw error;
      setTemplates((current) => [...current.filter((item) => item.id !== data.id), data].sort((a, b) => a.name.localeCompare(b.name)));
      setEditingTemplateId(data.id);
      addToast({ variant: "success", title: editingTemplateId ? "Template updated" : "Template saved" });
    } catch (error) {
      addToast({ variant: "error", title: "Could not save template", description: error.message });
    } finally {
      setTemplateSaving(false);
    }
  }

  async function deleteTemplate(template) {
    try {
      const { error } = await supabase.from("email_templates").delete().eq("id", template.id);
      if (error) throw error;
      setTemplates((current) => current.filter((item) => item.id !== template.id));
      if (editingTemplateId === template.id) {
        setEditingTemplateId("");
        setTemplateName("");
      }
      setPendingTemplateDeleteId("");
      addToast({ variant: "success", title: "Template deleted" });
    } catch (error) {
      addToast({ variant: "error", title: "Could not delete template", description: error.message });
    }
  }

  function validationError(now, candidateDocument = documentValue, unavailableIds = unavailableBlogPostIds) {
    if (!subject.trim()) return "Add a subject line";
    if (!plainTextFromDocument(candidateDocument).trim()) return "Add email content";
    const blogError = emailBlogPostValidationError(candidateDocument, unavailableIds);
    if (blogError) return blogError;
    const allowedTokens = new Set([...TOKENS.map((token) => token.value.slice(1, -1)), "name"]);
    const tokenValues = [subject, ...candidateDocument.flatMap((block) => block.type === "rich_text" ? [block.html] : block.type === "image" ? [block.alt] : [])];
    for (const value of tokenValues) {
      for (const match of value.matchAll(/\{([^{}]+)\}/g)) {
        if (!allowedTokens.has(match[1])) return `Remove unsupported personalization token {${match[1]}}`;
      }
    }
    if (candidateDocument.some((block) => block.type === "image" && !block.alt.trim())) return "Add alt text to every image or GIF";
    // #4383: a scheduled email's audience and time are fixed while its words are edited.
    if (editingCampaign) return null;
    if (!leadsMode && !selection) return "Choose an audience";
    if (selection?.type === "person" && (!isRecipientChosen(selection.recipient) || selection.recipient.eligible === false)) return "This person can't get this email";
    if (scheduleMode === "later" && (!scheduledLocal || new Date(scheduledLocal).getTime() <= now)) return "Choose a future send time";
    if (!estimate || estimate.will_receive < 1) return "This audience has no eligible recipients";
    return null;
  }

  /** #4959: why a text can't go to review yet (D3: only full admins send texts), or null. */
  function textReviewError(now) {
    if (!isAdmin) return "Only full admins send texts. Save it and mark it Ready for review.";
    if (!selection) return "Choose an audience";
    if (textOff) return "Texts go to audiences, plays, lists and People filters only.";
    if (scheduleMode === "later" && (!scheduledLocal || new Date(scheduledLocal).getTime() <= now)) return "Choose a future send time";
    return textBlocker(textBody, textBodyReady ? textEstimate : null, { estimateError: textEstimateError });
  }

  /** The review counts what will really go: a fresh text_estimate for these exact words. */
  async function refreshTextEstimate() {
    try {
      const fresh = await callEdgeFunction({ action: "text_estimate", audience, textBody: textBody.trim(), channel, textOnlyWithoutEmail: channel === "both" && textOnlyWithoutEmail });
      setTextEstimate(fresh);
      const blocker = textBlocker(textBody, fresh);
      if (blocker) {
        addToast({ variant: "error", title: blocker });
        return null;
      }
      return fresh;
    } catch (error) {
      if (error?.name === "SessionExpiredError") onSessionExpired?.();
      else addToast({ variant: "error", title: textErrorMessage(error) });
      return null;
    }
  }

  // #4959: the reviewed message the send key belongs to (kept in sessionStorage per draft, so a reload and resubmit
  // returns the first campaign).
  function sendKeyMessage() {
    return { channel, textBody: textBody.trim(), audience, scheduleMode, scheduledLocal, subject: channel === "both" ? subject.trim() : "" };
  }
  function sessionStore() {
    try { return globalThis.sessionStorage ?? null; } catch { return null; }
  }

  async function openReview(now) {
    if (channel === "text") {
      const error = textReviewError(now);
      if (error) {
        addToast({ variant: "error", title: error });
        return;
      }
      if (!(await refreshTextEstimate())) return;
      setTextTicked(false);
      setSendKey(sendKeyFor(sessionStore(), draft?.id, sendKeyMessage(), () => crypto.randomUUID()));
      setReviewOpen(true);
      return;
    }
    let candidateDocument = bodyEditorRef.current?.flush(documentValue) ?? documentValue;
    let unavailableIds = unavailableBlogPostIds;
    const ids = [...new Set(candidateDocument.filter((block) => block.type === "blog_post").map((block) => block.postId))];
    if (ids.length) {
      try {
        const result = await callEdgeFunction({ action: "blog_posts", ids });
        const refreshed = refreshEmailBlogPostSnapshots(candidateDocument, result.posts || []);
        candidateDocument = refreshed.document;
        unavailableIds = refreshed.unavailablePostIds;
        setUnavailableBlogPostIds(unavailableIds);
      } catch (refreshError) {
        if (refreshError?.name === "SessionExpiredError") onSessionExpired?.();
        addToast({ variant: "error", title: "Blog posts couldn't be checked", description: refreshError.message });
        return;
      }
    }
    setDocumentValue(candidateDocument);
    const error = validationError(now, candidateDocument, unavailableIds);
    if (error) {
      addToast({ variant: "error", title: error });
      return;
    }
    if (editingCampaign) {
      await saveScheduledEdits(candidateDocument);
      return;
    }
    if (channel === "both") {
      const textError = textReviewError(now);
      if (textError) {
        addToast({ variant: "error", title: textError });
        return;
      }
      if (!(await refreshTextEstimate())) return;
    }
    setCountTicked(false);
    setTextTicked(false);
    setSendKey(sendKeyFor(sessionStore(), draft?.id, sendKeyMessage(), () => crypto.randomUUID()));
    setReviewOpen(true);
  }

  // #4383: save the new words of a scheduled email (the server checks them
  // exactly as a new campaign and refuses once it has started sending).
  async function saveScheduledEdits(candidateDocument) {
    setSavingEdits(true);
    try {
      await callEdgeFunction({
        action: "update_scheduled_campaign",
        campaignId: editingCampaign.id,
        subject: subject.trim(),
        document: candidateDocument,
      });
      addToast({ variant: "success", title: "Scheduled email updated", description: "It keeps its time and its audience." });
      onEditingDone?.(true);
    } catch (error) {
      if (error?.name === "SessionExpiredError") onSessionExpired?.();
      else addToast({ variant: "error", title: "Changes were not saved", description: communicationsErrorMessage(error) });
    } finally {
      setSavingEdits(false);
    }
  }

  /** #4959: create a text (or the email and the text: "Both"). The server re-counts and checks both ticks. */
  async function confirmText() {
    setSending(true);
    try {
      const result = await callEdgeFunction({
        action: "create_campaign",
        channel,
        clientKey: sendKey,
        audience,
        textBody: textBody.trim(),
        textOnlyWithoutEmail: channel === "both" && textOnlyWithoutEmail,
        scheduledFor: scheduleMode === "later" ? new Date(scheduledLocal).toISOString() : null,
        timezone,
        ...textConfirmFields(textEstimate, textTicked, channel),
        ...(channel === "both" ? {
          subject: subject.trim(),
          document: documentValue,
          fromKey,
          confirmedCount: tickNeeded ? Number(estimate?.will_receive) : undefined,
        } : {}),
      });
      const campaign = result.campaign || {};
      clearSendKey(sessionStore(), draft?.id, sendKeyMessage());
      const held = Number(campaign.held || 0);
      addToast({
        variant: "success",
        title: channel === "both"
          ? (scheduleMode === "later" ? "Email and text scheduled" : "Email and text on their way")
          : (scheduleMode === "later" ? "Text scheduled" : "Texts on their way"),
        description: `${Number(campaign.recipient_count || 0).toLocaleString()} texts${held ? `; ${held.toLocaleString()} held until 8 AM in Nigeria` : ""}.`,
      });
      setReviewOpen(false);
      setSubject("");
      setDocumentValue(defaultDocument());
      setTextBody("");
      setSelection(null);
      setChips([]);
      setAudienceNote(null);
      setCountTicked(false);
      setTextTicked(false);
      setScheduleMode("now");
      setScheduledLocal("");
      const sentDraft = draft;
      setDraft(null);
      setSavedFingerprint(null);
      clearRecoveryCopy(browserStorage());
      if (sentDraft && draftEditable) {
        deleteEmailDraft(sentDraft.id)
          .then(() => setDrafts((current) => current.filter((item) => item.id !== sentDraft.id)))
          .catch((error) => addToast({ variant: "error", title: "Sent, but its draft is still listed", description: draftErrorMessage(error) }));
      }
    } catch (error) {
      if (error?.name === "SessionExpiredError") onSessionExpired?.();
      else if (["count_changed", "count_confirmation_required", "cost_changed", "cost_confirmation_required"].includes(error?.message)) {
        // The count or the cost moved since review: count again, untick, say the new numbers.
        setTextTicked(false);
        setCountTicked(false);
        try {
          const fresh = await callEdgeFunction({ action: "text_estimate", audience, textBody: textBody.trim(), channel, textOnlyWithoutEmail: channel === "both" && textOnlyWithoutEmail });
          setTextEstimate(fresh);
          addToast({ variant: "error", title: `The count changed to ${Number(fresh?.can_text || 0).toLocaleString()} (${usdTotal(fresh?.cost)}). Check it again.` });
        } catch {
          setTextAttempt((n) => n + 1);
          addToast({ variant: "error", title: "The count changed. Check it again." });
        }
      } else if (error?.message === "audience_changed") {
        await audienceChanged();
        addToast({ variant: "error", title: "This audience changed. Check the count and tick again." });
      } else {
        addToast({ variant: "error", title: "The text was not sent", description: textErrorMessage(error) });
      }
    } finally {
      setSending(false);
    }
  }

  async function confirmCampaign() {
    if (channel !== "email") {
      await confirmText();
      return;
    }
    setSending(true);
    try {
      const result = await callEdgeFunction({
        action: "create_campaign",
        audience,
        subject: subject.trim(),
        document: documentValue,
        scheduledFor: scheduleMode === "later" ? new Date(scheduledLocal).toISOString() : null,
        timezone,
        // #4959: the server checks both against its own list and its own count.
        fromKey,
        confirmedCount: tickNeeded ? Number(estimate?.will_receive) : undefined,
      });
      const campaign = result.campaign;
      addToast({
        variant: "success",
        title: scheduleMode === "later" ? "Email scheduled" : "Email queued",
        description: `${campaign.will_receive.toLocaleString()} recipient${campaign.will_receive === 1 ? "" : "s"}; ${campaign.skipped_opt_out.toLocaleString()} opted out.`,
      });
      setReviewOpen(false);
      setSubject("");
      setDocumentValue(defaultDocument());
      setLeadTarget(null);
      setSelection(null);
      setChips([]);
      setAudienceNote(null);
      setCountTicked(false);
      setScheduleMode("now");
      setScheduledLocal("");
      // #4255: a sent email leaves the shared drafts (when we may remove it).
      const sentDraft = draft;
      setDraft(null);
      setSavedFingerprint(null);
      clearRecoveryCopy(browserStorage());
      if (sentDraft && draftEditable) {
        deleteEmailDraft(sentDraft.id)
          .then(() => setDrafts((current) => current.filter((item) => item.id !== sentDraft.id)))
          .catch((error) => addToast({ variant: "error", title: "Email sent, but its draft is still listed", description: draftErrorMessage(error) }));
      }
    } catch (error) {
      if (error?.name === "SessionExpiredError") onSessionExpired?.();
      else if (error?.message === "count_changed" || error?.message === "count_confirmation_required") {
        // The count moved since review: count again, untick, say the new number.
        setCountTicked(false);
        try {
          const fresh = await callEdgeFunction({ action: "estimate", audience });
          setEstimate(fresh);
          addToast({ variant: "error", title: `The count changed to ${Number(fresh?.will_receive || 0).toLocaleString()}. Check it and tick again.` });
        } catch {
          setEstimateAttempt((n) => n + 1);
          addToast({ variant: "error", title: "The count changed. Check it and tick again." });
        }
      } else if (error?.message === "audience_changed") {
        await audienceChanged();
        addToast({ variant: "error", title: "This audience changed. Check the count and tick again." });
      } else {
        addToast({ variant: "error", title: "Campaign was not queued", description: leadsSendError(error)?.message || audienceErrorMessage(error) });
      }
    } finally {
      setSending(false);
    }
  }

  const tickNeeded = needsCountTick(selection, estimate?.will_receive);
  const byGroup = groupBreakdown(estimate);
  const listNames = useMemo(() => Object.fromEntries((audiences?.lists || []).map((l) => [l.id, l.name])), [audiences]);
  const chipNames = useMemo(() => ({
    language: Object.fromEntries((metadata.languages || []).map((l) => [l.value, l.label])),
    brand_id: Object.fromEntries((metadata.brands || []).map((b) => [b.value, b.label])),
  }), [metadata]);
  const selectedItem = useMemo(() => {
    if (selection?.type === "saved") return (audiences?.audiences || []).find((a) => a.id === selection.id) || null;
    if (selection?.type === "list") return (audiences?.lists || []).find((l) => l.id === selection.id) || null;
    return null;
  }, [audiences, selection]);
  const selectionName = selection?.type === "everyone" ? "Everyone"
    : selection?.type === "people" ? "People filter"
      : selection?.name || selectedItem?.name || (selection ? "…" : "Choose audience");
  const fixedChips = selection?.type === "saved"
    ? definitionChips(selectedItem, { listNames, names: chipNames })
    : selection?.type === "list" ? [{ key: "list", field: "List", value: selectedItem?.name || selection.name || "A list" }]
      : selection?.type === "people" ? filterChips(selection.filter).map((c) => ({ key: c.key, field: c.label.split(": ")[0], value: c.label.split(": ").slice(1).join(": ") }))
        : [];
  let buttonCount = null;
  if (selection?.type === "everyone") {
    buttonCount = everyoneCount === null ? "…" : everyoneCount === undefined ? "—" : Number(everyoneCount).toLocaleString();
  } else if (selection?.type === "saved" || selection?.type === "list") {
    // The picker's own number (matched, less those who reached the goal), never will-receive.
    const counted = pickerCount(counts, selection.id);
    buttonCount = counted !== null ? counted.toLocaleString() : countsError ? "—" : "…";
  }
  const audienceLabel = leadsMode
    ? audienceSummary(leadTarget.mode, {}, estimate, null, leadTarget)
    : selection?.type === "person" ? (selection.recipient?.display_name || "One person")
      : selection ? `${selectionName}${estimate ? ` (${Number(estimate.will_receive).toLocaleString()})` : ""}` : "Choose audience";
  const personChip = selection?.type === "person" ? {
    text: `To ${selection.recipient?.display_name || "this person"} · ${selection.recipient?.email || ""}`,
    title: `${selection.recipient?.display_name || ""} ${selection.recipient?.email || ""}`,
    exclusion: selection.recipient?.eligible === false ? selection.recipient.exclusion : null,
  } : null;

  function pickAudience(item) {
    setPickerOpen(false);
    setChips([]);
    setAudienceNote(null);
    setCountTicked(false);
    if (item.type === "everyone") setSelection({ type: "everyone" });
    else setSelection({ type: item.type, id: item.id, revision: item.item.revision, name: item.name, kind: item.kind });
  }

  async function pickerAction(action, item) {
    setPickerOpen(false);
    if (action === "edit" || action === "duplicate" || action === "history") {
      setSheet({ kind: "play", mode: action, sheetKind: item.kind === "audience" ? "audience" : "play", item: item.item });
    } else {
      setConfirmAction({ action, item });
    }
  }

  async function runConfirm() {
    if (!confirmAction) return;
    const { action, item } = confirmAction;
    setConfirmBusy(true);
    try {
      if (action === "rebuild") {
        const result = await rebuildList({ id: item.id, expectedRevision: item.item.revision });
        // #4959: the rebuilt rows are added (new people, card notes) before the list is used again.
        if (Number(result?.list?.to_add) > 0) await addListPeople({ id: result.list.id, revision: result.list.revision, total: result.list.to_add });
        addToast({ variant: "success", title: `Rebuilt: ${Number(result.matched).toLocaleString()} matched (+${result.added}, −${result.removed})` });
      } else if (item.type === "list") {
        await archiveList({ id: item.id, archived: true });
        addToast({ variant: "success", title: "List archived" });
      } else {
        await archiveAudience({ id: item.id, expectedRevision: item.item.revision, archived: true });
        addToast({ variant: "success", title: "Archived" });
      }
      if (selection?.id === item.id && action !== "rebuild") setSelection(null);
      const data = await loadAudiences();
      if (action === "rebuild" && selection?.id === item.id && data) {
        const fresh = (data.lists || []).find((l) => l.id === item.id);
        if (fresh) setSelection({ ...selection, revision: fresh.revision });
      }
      setConfirmAction(null);
    } catch (error) {
      addToast({ variant: "error", title: action === "rebuild" ? "Couldn't rebuild" : "Couldn't archive", description: audienceErrorMessage(error) });
    } finally {
      setConfirmBusy(false);
    }
  }

  /** #4959: finish adding a list's new people and cards (a list saved or rebuilt but not finished). */
  async function finishListAdding(list) {
    if (!list || listAdding) return;
    setListAddError(null);
    setListAdding({ done: 0, total: Number(list.to_add || 0) });
    try {
      const result = await addListPeople({ id: list.id, revision: list.revision, total: Number(list.to_add || 0), onProgress: setListAdding });
      addToast({ variant: "success", title: "Everyone on the list is added" });
      if (Number(result?.failed_total) > 0) {
        addToast({ variant: "warning", title: `${Number(result.failed_total).toLocaleString()} rows couldn't be added`, description: "Rebuild the list to try them again." });
      }
      if (result?.refresh_error) {
        addToast({ variant: "warning", title: "The new people take up to a minute to count", description: "Wait a minute before you send, so the count includes them." });
      }
      await loadAudiences();
      setEstimateAttempt((n) => n + 1);
    } catch (error) {
      setListAddError(audienceErrorMessage(error));
    } finally {
      setListAdding(null);
    }
  }

  async function restoreArchived(item) {
    try {
      if (item.type === "list") await archiveList({ id: item.id, archived: false });
      else await archiveAudience({ id: item.id, expectedRevision: item.item.revision, archived: false });
      addToast({ variant: "success", title: `Restored “${item.name}”` });
      await loadAudiences();
    } catch (error) {
      addToast({ variant: "error", title: "Couldn't restore", description: audienceErrorMessage(error) });
    }
  }

  // §5.7: move this browser's old saved groups to the team (admins). The key is forgotten only once every group saved.
  async function moveGroupsToTeam() {
    setMovingGroups(true);
    let moved = 0;
    try {
      for (const group of legacyGroups) {
        const payload = { kind: "audience", name: group.name, source: "migrate", definition: { v: 1, lists: [], exclude_lists: [], rules: [group.filter] } };
        try {
          await saveAudience({ payload });
        } catch (error) {
          if (!/name_taken/.test(`${error.code} ${error.message}`)) throw error;
          await saveAudience({ payload: { ...payload, name: `${group.name.slice(0, 76)} (2)` } });
        }
        moved += 1;
      }
      clearLegacySavedGroups(browserStorage());
      setLegacyGroups([]);
      addToast({ variant: "success", title: `Moved ${moved} saved ${moved === 1 ? "group" : "groups"} to the team` });
      await loadAudiences();
    } catch (error) {
      addToast({ variant: "error", title: "Couldn't move every group", description: `${moved} moved. ${audienceErrorMessage(error)}` });
    } finally {
      setMovingGroups(false);
    }
  }

  const textLockedForMe = usesText && !isAdmin;
  const textRoutes = (textEstimate?.by_country || []).map((c) => c.route);
  const channelTemplates = templates.filter((t) => (t.channel || "email") === (channel === "text" ? "text" : "email"));
  const draftStatusText = draftSaving
    ? "Saving…"
    : draft
      ? `${draftAuthorLabel(draft, myEmail) === "You" ? "Your draft" : `${draftAuthorLabel(draft, myEmail)}'s draft`} · ${draftDirty ? "Unsaved changes" : `Saved ${formatRelativeTime(draft.updated_at)}`}${draftEditable ? "" : " · Read only for you"}`
      : draftDirty
        ? "Not saved yet"
        : "Drafts are shared with your team.";
  // #4959 §5.2: the draft actions. On the Email page they sit on the header row; anywhere else, on the card.
  const draftActions = editingCampaign ? (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="info">Editing a scheduled email</Badge>
      <Button variant="secondary" size="sm" onClick={() => onEditingDone?.(false)} disabled={savingEdits}>Stop editing</Button>
    </div>
  ) : (
    <div className="flex min-w-0 flex-nowrap items-center gap-2" data-email-draft-actions>
      <span className={`min-w-0 max-w-[240px] truncate text-xs text-[var(--color-text-tertiary)] ${headerSlot ? "hidden min-[1440px]:block" : ""}`} aria-live="polite" title={draftStatusText}>{draftStatusText}</span>
      <Button className="shrink-0" variant="secondary" size="sm" icon={FileText} title="Drafts" aria-label={`Drafts${drafts.length ? ` (${drafts.length})` : ""}`} onClick={() => { setDraftsOpen(true); void refreshDrafts(); }}>
        <span className={headerSlot ? "hidden min-[1280px]:inline" : ""}>Drafts</span>{drafts.length ? <span className="ml-0.5 inline-grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[var(--gray-100)] px-1 text-[11px] tabular-nums">{drafts.length}</span> : null}
      </Button>
      <Button className="shrink-0" variant="secondary" size="sm" icon={Save} title={draft && !draftEditable ? "Save as my copy" : "Save draft"} aria-label={draft && !draftEditable ? "Save as my copy" : "Save draft"} onClick={() => void saveDraft({ status: "draft" })} loading={draftSaving} disabled={draftConflict}>
        <span className={headerSlot ? "hidden min-[1280px]:inline" : ""}>{draft && !draftEditable ? "Save as my copy" : "Save draft"}</span>
      </Button>
      <Button className="shrink-0" variant="secondary" size="sm" icon={ListChecks} title="Ready for review" aria-label="Ready for review" onClick={() => void saveDraft({ status: "ready_for_review" })} disabled={draftSaving || draftConflict || (draft?.status === "ready_for_review" && !draftDirty)}>
        <span className={headerSlot ? "hidden min-[1280px]:inline" : ""}>Ready for review</span>
      </Button>
      <span className="relative shrink-0">
        <Button id="email-more-button" variant="ghost" size="sm" icon={MoreHorizontal} aria-label="More" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)} />
        {moreOpen && (
          <div role="menu" className="absolute right-0 top-full z-40 mt-1 w-48 rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-1 shadow-lg" onMouseLeave={() => setMoreOpen(false)}>
            <button type="button" role="menuitem" disabled={draftSaving} onClick={() => { setMoreOpen(false); void leaveCurrentEmail(startNewEmail); }} className="flex h-8 w-full items-center gap-2 whitespace-nowrap rounded-lg px-2 text-left text-[13px] hover:bg-[var(--gray-50)]">
              <FilePlus className="h-3.5 w-3.5" aria-hidden="true" />New email
            </button>
            <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setEditingTemplateId(""); setTemplateName(""); setPendingTemplateDeleteId(""); setTemplateManagerOpen(true); }} className="flex h-8 w-full items-center gap-2 whitespace-nowrap rounded-lg px-2 text-left text-[13px] hover:bg-[var(--gray-50)]">
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />Manage templates
            </button>
          </div>
        )}
      </span>
    </div>
  );

  // #4452 §5.7: the body editor is shared with the forms automation step.
  const emailEditor = (
    <EmailBodyEditor
      ref={bodyEditorRef}
      value={documentValue}
      onChange={setDocumentValue}
      tokens={TOKENS}
      imageUpload={uploadAsset}
      uploading={uploading}
      onPickBlogPost={setBlogPickerBlockId}
      unavailableBlogPostIds={unavailableBlogPostIds}
      emptyDocument={defaultDocument}
    />
  );
  const textEditor = (
    <TextEditor
      value={textBody}
      onChange={(next) => { setTextBody(next); setTextTicked(false); }}
      estimate={textBodyReady ? textEstimate : null}
      estimating={textEstimating}
      pricesError={/^cost_unavailable/.test(textEstimateError?.message || "")}
    />
  );
  const showTextPreview = channel === "text" || (channel === "both" && previewTab === "text");

  return (
    <div className={`grid min-h-0 min-w-0 flex-1 gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(320px,0.8fr)] ${headerSlot ? "grid-rows-[minmax(0,1fr)]" : "grid-rows-[auto_minmax(0,1fr)]"}`} data-email-write={channel}>
      {headerSlot ? createPortal(draftActions, headerSlot) : (
        <div className="xl:col-span-2" data-email-draft-bar>{draftActions}</div>
      )}
      <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] shadow-[var(--shadow-sm)]" data-email-composer>
        {!providerConfigured && usesEmail && (
          <div role="alert" className="shrink-0 border-b border-amber-200 bg-amber-50 px-5 py-2 text-sm text-amber-900">
            Preview is available, but sending email is disabled until the Resend provider is configured.
          </div>
        )}
        {(draftConflict || draftError) && (
          <div role="alert" className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <p>{draftError || "Someone saved this draft after you opened it. Load their version, or save yours as a copy."}</p>
            {draftConflict && (
              <div className="mt-1.5 flex flex-wrap gap-3">
                <button type="button" className="font-semibold underline" onClick={() => void reloadLatestDraft()}>Load their version</button>
                <button type="button" className="font-semibold underline" onClick={() => void saveDraft({ asCopy: true })}>Save mine as a copy</button>
              </div>
            )}
          </div>
        )}

        {editingCampaign ? (
          <div className="shrink-0 border-b border-[var(--gray-200)] px-4 py-3" data-email-editing-audience>
            <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">Audience</h2>
            <p className="text-xs text-[var(--color-text-secondary)]">The audience was counted when this email was scheduled and stays the same. To change who gets it, cancel it and write a new email.</p>
          </div>
        ) : (
        <div className="shrink-0 border-b border-[var(--gray-200)] px-4 py-2.5" data-email-audience>
          {isAdmin && legacyGroups.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100" role="status">
              <span>This browser has {legacyGroups.length} saved {legacyGroups.length === 1 ? "group" : "groups"}. Move them to the team so everyone can use them.</span>
              <span className="flex items-center gap-2">
                <Button size="sm" onClick={() => void moveGroupsToTeam()} loading={movingGroups}>Move to team</Button>
                <Button size="sm" variant="secondary" onClick={() => {
                  try { globalThis.sessionStorage?.setItem("mingla_admin_groups_banner_hidden", "1"); } catch { /* no session storage */ }
                  setLegacyGroups([]);
                }}>Not now</Button>
              </span>
            </div>
          )}
          {leadsMode ? (
            <div className="flex flex-col gap-2" data-leads-audience={leadTarget.mode}>
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--gray-200)] bg-[var(--gray-50)] px-3 py-2.5 text-sm">
                <span className="font-semibold text-[var(--color-text-primary)]">
                  {leadTarget.mode === "leads" ? `${estimate?.matched ?? "…"} leads from Leads` : `Reply to ${leadTarget?.name || "this lead"}`}
                </span>
                <button type="button" onClick={clearLeadAudience} className="whitespace-nowrap text-xs font-semibold text-[var(--color-brand-700)] hover:underline">Change audience</button>
              </div>
              {leadTarget.mode === "lead_reply" && (
                <p className="text-xs text-[var(--color-text-secondary)]">One-to-one reply. It goes even without marketing consent; don't use it for promotions.</p>
              )}
              {leadError && (
                <p role="alert" className="text-sm text-[var(--color-error-700)]">
                  {leadError.message}{" "}
                  {leadError.key === "lead_selection_expired" && <a href="#/inbound" className="font-semibold underline">Back to Leads</a>}
                </p>
              )}
            </div>
          ) : (
            <AudienceRow
              showLabel={false}
              summaryOverride={usesText ? (
                <TextCountLine
                  channel={channel}
                  estimate={textEstimate}
                  emailEstimate={estimate}
                  loading={textEstimating || (channel === "both" && estimating)}
                  error={textEstimateError}
                  onRetry={() => setTextAttempt((n) => n + 1)}
                />
              ) : null}
              selection={selection}
              buttonLabel={selectionName}
              buttonCount={buttonCount}
              fixedChips={fixedChips}
              chips={chips}
              names={chipNames}
              canAddFilters={selection?.type === "saved" || selection?.type === "list"}
              estimate={estimate}
              estimating={estimating}
              estimateError={estimateError}
              onRetry={() => setEstimateAttempt((n) => n + 1)}
              onRemoveChip={(i) => { setCountTicked(false); setChips(chips.filter((_, j) => j !== i)); }}
              onRemoveLastChip={() => { setCountTicked(false); setChips(chips.slice(0, -1)); }}
              pickerOpen={pickerOpen}
              setPickerOpen={setPickerOpen}
              addOpen={addOpen}
              setAddOpen={setAddOpen}
              personChip={personChip}
              onRemovePerson={() => { setSelection(null); setAudienceNote(null); }}
              renderPicker={({ close, triggerId }) => (
                <AudiencePicker
                  data={audiences}
                  loading={audiencesLoading}
                  loadError={audiencesError}
                  onRetry={() => void loadAudiences()}
                  counts={counts}
                  countsError={countsError}
                  everyoneCount={everyoneCount}
                  isAdmin={isAdmin}
                  selectedId={selection?.id || (selection?.type === "everyone" ? "everyone" : null)}
                  onPick={pickAudience}
                  onAction={(action, item) => void pickerAction(action, item)}
                  onFooter={(which) => {
                    close();
                    if (which === "new_play") setSheet({ kind: "play", mode: "new", sheetKind: "play", item: null });
                    else setSheet({ kind: "list", listMode: which === "csv" ? "csv" : "paste" });
                  }}
                  onRestore={(item) => void restoreArchived(item)}
                  onClose={close}
                  triggerId={triggerId}
                />
              )}
              renderAddFilter={({ close, triggerId }) => (
                <AddFilterMenu
                  facets={facets}
                  languages={metadata.languages}
                  usedKeys={chips.map((c) => c.key)}
                  onPick={(chip) => { setCountTicked(false); setChips([...chips, chip]); close(); }}
                  onClose={close}
                  triggerId={triggerId}
                />
              )}
            />
          )}
          {audienceNote && <p className="mt-2 text-xs text-amber-700" role="status">{audienceNote}</p>}
          {selection?.type === "list" && Number(selectedItem?.to_add) > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200" role="status" data-list-to-add>
              <span className="min-w-0 flex-1">
                {listAdding
                  ? `Adding people and cards: ${Number(listAdding.done).toLocaleString()} of ${Number(listAdding.total).toLocaleString()}`
                  : `${Number(selectedItem.to_add).toLocaleString()} rows on this list are not added to People and the pipeline yet, so they won't get this email.`}
                {listAddError ? ` ${listAddError}` : ""}
              </span>
              {isAdmin
                ? <Button size="sm" variant="secondary" loading={Boolean(listAdding)} onClick={() => void finishListAdding(selectedItem)}>Finish adding</Button>
                : <span>An admin can finish adding them.</span>}
            </div>
          )}
          {usesEmail && !leadsMode && !estimating && selection?.type === "everyone" && byGroup.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--color-text-tertiary)]" aria-label="Will receive, by group">
              {byGroup.map((group) => <span key={group.key}>{group.label}: <strong className="tabular-nums text-[var(--color-text-secondary)]">{group.count.toLocaleString()}</strong></span>)}
            </div>
          )}
        </div>

        )}

        {/* #4959 §5.3 row 2: how and what. The channel, then the From and Subject (email) or who texts go out as. */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--gray-200)] px-4 py-2.5 xl:flex-nowrap" data-email-row2>
          {!editingCampaign && (
            <ChannelSwitch value={channel} onChange={changeChannel} disabledIds={textOff ? ["text", "both"] : []} />
          )}
          {/* #4959 §8.6: the From choice; a scheduled email being edited keeps the sender it was scheduled with. */}
          {usesEmail && !editingCampaign && (
            <span className="relative shrink-0" data-from-chip>
              <button
                id="email-from-chip"
                type="button"
                aria-haspopup="dialog"
                aria-expanded={fromOpen}
                onClick={() => setFromOpen((v) => !v)}
                title={fromOption ? `${fromOption.from_name} <${fromOption.from_email}>` : undefined}
                className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-xs text-[var(--color-text-secondary)] hover:border-[var(--color-text-primary)]"
              >
                From <b className="max-w-[120px] truncate font-semibold text-[var(--color-text-primary)]">{fromOption?.from_name || ADMIN_EMAIL_SENDER.name}</b>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <div ref={fromPopoverRef} role="dialog" aria-label="Who the email is from" className={fromOpen ? "absolute left-0 top-full z-30 mt-2 w-[min(560px,calc(100vw-2rem))] rounded-2xl border border-[var(--color-text-primary)] bg-[var(--color-background-primary)] p-3.5 shadow-xl" : "hidden"}>
                <FromSelect
                  callEdgeFunction={callEdgeFunction}
                  value={fromKey}
                  onChange={setFromKey}
                  onOption={setFromOption}
                  onSessionExpired={onSessionExpired}
                />
              </div>
            </span>
          )}
          {usesEmail && (
            <div className="relative min-w-[160px] flex-1">
              <label htmlFor="email-subject" className="sr-only">Subject</label>
              <input id="email-subject" ref={subjectRef} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="A clear, personal subject line" className="h-9 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] pl-3 pr-10 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand-500)] focus:ring-2 focus:ring-[var(--color-brand-100)]" />
              <details className="absolute right-1 top-1"><summary title="Insert a name or detail" aria-label="Insert a name or detail" className="grid h-7 w-7 cursor-pointer list-none place-items-center rounded-md text-[13px] font-semibold text-[var(--color-text-tertiary)] hover:bg-[var(--gray-100)]">{"{ }"}</summary><div className="absolute right-0 z-30 mt-1 w-44 rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-1 shadow-lg">{TOKENS.map((token) => <button key={token.value} type="button" onClick={() => insertToken(token.value)} className="block w-full rounded px-2 py-1.5 text-left text-xs hover:bg-[var(--gray-50)]">{token.label}</button>)}</div></details>
            </div>
          )}
          {usesText && <SendsAsChip rows={textEstimate?.sends_as || []} compact={channel === "both"} />}
          {channel === "text" && <span className="ml-auto"><TextMeter body={textBody} routes={textRoutes} compact /></span>}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4" data-email-body-pane>
          {channel === "email" && emailEditor}
          {channel === "text" && textEditor}
          {channel === "both" && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(300px,1fr)]">
              <div className="min-w-0"><p className="mb-2 text-xs font-semibold text-[var(--color-text-tertiary)]">Email</p>{emailEditor}</div>
              <div className="min-w-0">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[var(--color-text-tertiary)]">Text</p>
                  <label className="flex items-center gap-1.5 whitespace-nowrap text-xs text-[var(--color-text-secondary)]">
                    <input type="checkbox" className="h-4 w-4" checked={textOnlyWithoutEmail} onChange={(e) => { setTextOnlyWithoutEmail(e.target.checked); setTextTicked(false); }} />
                    Text only people without email
                  </label>
                </div>
                {textEditor}
              </div>
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-[var(--gray-200)] px-4 py-2.5" data-email-footer>
          <div className="flex items-center gap-2">
            <label className="sr-only" htmlFor="email-template-select">Template</label>
            <select id="email-template-select" value="" onChange={(event) => loadTemplate(event.target.value)} className="h-8 max-w-[200px] rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2 text-xs text-[var(--color-text-primary)]">
              <option value="">{channel === "text" ? "Text template…" : "Template…"}</option>
              {channelTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
            </select>
            <button
              type="button"
              onClick={() => {
                setEditingTemplateId("");
                setTemplateName("");
                setPendingTemplateDeleteId("");
                setTemplateManagerOpen(true);
              }}
              className="h-8 whitespace-nowrap rounded-lg border border-[var(--gray-300)] px-3 text-xs font-semibold text-[var(--color-text-secondary)] hover:border-[var(--color-brand-300)] hover:text-[var(--color-brand-700)]"
            >
              Manage
            </button>
          </div>
          {editingCampaign ? (
            <Button className="ml-auto" icon={Save} onClick={() => openReview(Date.now())} loading={savingEdits} disabled={!providerConfigured || savingEdits}>
              Save changes
            </Button>
          ) : (<>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-pressed={scheduleMode === "now"} onClick={() => setScheduleMode("now")} className={`h-8 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold ${scheduleMode === "now" ? "border-[var(--color-brand-500)] bg-[var(--color-brand-50)] text-[var(--color-brand-700)]" : "border-[var(--gray-300)]"}`}>Send now</button>
              <button type="button" aria-pressed={scheduleMode === "later"} onClick={() => setScheduleMode("later")} className={`h-8 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold ${scheduleMode === "later" ? "border-[var(--color-brand-500)] bg-[var(--color-brand-50)] text-[var(--color-brand-700)]" : "border-[var(--gray-300)]"}`}>Schedule</button>
              {scheduleMode === "later" && <CalendarInput mode="datetime" value={scheduledLocal} onChange={(event) => setScheduledLocal(event.target.value)} className="h-8 w-[200px] rounded-lg border border-[var(--gray-300)] px-2 text-xs" />}
              <span className="text-[11px] text-[var(--color-text-tertiary)]">{timezone}</span>
            </div>
            <Button className="xl:hidden" variant="secondary" size="sm" icon={Monitor} aria-expanded={previewOpen} onClick={() => setPreviewOpen((v) => !v)}>Preview</Button>
            <span className="ml-auto" title={textLockedForMe ? "Only full admins send texts" : undefined}>
              <Button icon={textLockedForMe ? Lock : scheduleMode === "later" ? CalendarClock : Send} onClick={() => openReview(Date.now())} disabled={(usesEmail && !providerConfigured) || sending || textLockedForMe} aria-label={textLockedForMe ? "Only full admins send texts" : undefined}>
                Review {scheduleMode === "later" ? "schedule" : "send"}
              </Button>
            </span>
          </>)}
        </div>
      </section>

      <aside className={`min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] shadow-[var(--shadow-sm)] xl:flex ${previewOpen ? "max-xl:fixed max-xl:inset-y-3 max-xl:right-3 max-xl:z-50 max-xl:flex max-xl:w-[420px] max-xl:max-w-[calc(100vw-24px)] max-xl:shadow-xl" : "max-xl:hidden"}`} data-email-preview>
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--gray-200)] px-4">
          <div className="min-w-0">
            {previewOpen && <button type="button" onClick={() => setPreviewOpen(false)} className="mb-0.5 whitespace-nowrap text-xs font-semibold text-[var(--color-text-secondary)] underline xl:hidden">Close preview</button>}
            <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">Live preview</h2>
            <p className="truncate text-[11px] text-[var(--color-text-tertiary)]">{showTextPreview ? "Text preview · as Maya" : "Personalized as Maya · exact email shell"}</p>
          </div>
          {channel === "both" ? (
            <div className="flex rounded-lg bg-[var(--gray-100)] p-1" role="group" aria-label="Preview">
              {["email", "text"].map((tab) => (
                <button key={tab} type="button" aria-pressed={previewTab === tab} onClick={() => setPreviewTab(tab)} className={`h-7 whitespace-nowrap rounded-md px-2.5 text-xs ${previewTab === tab ? "bg-[var(--color-background-primary)] font-semibold text-[var(--color-text-primary)] shadow-sm" : "text-[var(--color-text-tertiary)]"}`}>{tab === "email" ? "Email" : "Text"}</button>
              ))}
            </div>
          ) : channel === "email" ? (
            <div className="flex rounded-lg bg-[var(--gray-100)] p-1">
              <button type="button" aria-label="Desktop preview" aria-pressed={previewMode === "desktop"} onClick={() => setPreviewMode("desktop")} className={`rounded-md p-1.5 ${previewMode === "desktop" ? "bg-[var(--color-background-primary)] text-[var(--color-text-primary)] shadow-sm" : "text-[var(--color-text-tertiary)]"}`}><Monitor className="h-4 w-4" /></button>
              <button type="button" aria-label="Mobile preview" aria-pressed={previewMode === "mobile"} onClick={() => setPreviewMode("mobile")} className={`rounded-md p-1.5 ${previewMode === "mobile" ? "bg-[var(--color-background-primary)] text-[var(--color-text-primary)] shadow-sm" : "text-[var(--color-text-tertiary)]"}`}><Smartphone className="h-4 w-4" /></button>
            </div>
          ) : null}
        </div>
        {showTextPreview ? (
          <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--gray-50)] p-4">
            <TextPreview body={textBody} estimate={textEstimate} />
          </div>
        ) : (
          <>
            <div className="shrink-0 border-b border-[var(--gray-200)] px-4 py-2 text-xs">
              <p className="truncate text-[var(--color-text-tertiary)]">To: <span className="font-medium text-[var(--color-text-primary)]">{audienceLabel}</span></p>
              <p className="truncate text-[var(--color-text-tertiary)]">Subject: <span className="font-medium text-[var(--color-text-primary)]">{replacePreviewTokens(subject) || "No subject yet"}</span></p>
            </div>
            <div className="relative flex min-h-[260px] flex-1 justify-center overflow-auto bg-[var(--gray-100)] p-3">
              {previewLoading && <div className="absolute right-4 top-4 z-10 rounded-full bg-white p-2 shadow"><Spinner size="xs" /></div>}
              <div className={`overflow-hidden rounded-xl bg-white transition-all ${previewMode === "mobile" ? "w-[320px]" : "w-full"}`}>
                {serverPreview ? (
                  <iframe title="Rendered email preview" sandbox="allow-popups" srcDoc={serverPreview} className="h-[720px] w-full border-0 bg-white" />
                ) : (
                  <LocalEmailPreview subject={subject} documentValue={documentValue} sender={fromOption} />
                )}
              </div>
            </div>
          </>
        )}
      </aside>

      <EmailBlogPostPicker
        open={blogPickerBlockId !== null}
        onClose={() => setBlogPickerBlockId(null)}
        callEdgeFunction={callEdgeFunction}
        existingPostIds={new Set(documentValue.filter((block) => block.type === "blog_post" && block.id !== blogPickerBlockId).map((block) => block.postId))}
        onChoose={chooseBlogPost}
      />

      <Modal open={draftsOpen} onClose={() => setDraftsOpen(false)} title="Team email drafts" size="md">
        <ModalBody>
          {draftsLoading && drafts.length === 0 ? (
            <div className="flex justify-center py-8"><Spinner /></div>
          ) : draftsError ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              <p>{draftsError}</p>
              <button type="button" className="mt-2 font-semibold underline" onClick={() => void refreshDrafts()}>Try again</button>
            </div>
          ) : drafts.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[var(--gray-300)] px-4 py-6 text-center text-sm text-[var(--color-text-tertiary)]">
              No drafts yet. Save an email as a draft and your whole team can open it here.
            </p>
          ) : (
            <ul className="max-h-96 space-y-2 overflow-y-auto pr-1" aria-label="Email drafts">
              {drafts.map((row) => {
                const editable = canEditDraft(row, { userId: myUserId, isAdmin });
                return (
                  <li key={row.id} className={`rounded-lg border px-3 py-3 ${draft?.id === row.id ? "border-[var(--color-brand-300)] bg-[var(--color-brand-50)]" : "border-[var(--gray-200)] bg-[var(--color-background-primary)]"}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[var(--color-text-primary)]">{row.subject || "Untitled draft"}</p>
                        <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
                          {draftAuthorLabel(row, myEmail)} · edited {formatRelativeTime(row.updated_at)}
                        </p>
                        <div className="mt-1"><Badge variant={row.status === "ready_for_review" ? "info" : "default"}>{DRAFT_STATUS_LABELS[row.status] || "Draft"}</Badge></div>
                      </div>
                      {pendingDraftDeleteId !== row.id && (
                        <div className="flex shrink-0 items-center gap-3">
                          <button
                            type="button"
                            className="text-xs font-semibold text-[var(--color-brand-700)] hover:underline"
                            onClick={() => void leaveCurrentEmail(() => { openDraft(row); setDraftsOpen(false); })}
                          >
                            Open
                          </button>
                          {editable && (
                            <button type="button" className="text-xs font-semibold text-red-600 hover:underline" onClick={() => setPendingDraftDeleteId(row.id)}>
                              Delete
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {pendingDraftDeleteId === row.id && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-800">
                        <span>Delete this draft for the whole team?</span>
                        <span className="flex items-center gap-2">
                          <button type="button" onClick={() => setPendingDraftDeleteId("")} className="font-semibold hover:underline">Keep</button>
                          <button type="button" onClick={() => void removeDraft(row)} className="rounded-md bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700">Delete</button>
                        </span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setDraftsOpen(false)}>Done</Button>
        </ModalFooter>
      </Modal>

      <Modal open={discardPrompt !== null} onClose={() => setDiscardPrompt(null)} title="Leave this email?" size="sm">
        <ModalBody>
          <p className="text-sm text-[var(--color-text-secondary)]">
            {draft && !draftEditable
              ? "You can't save changes to someone else's draft. Save yours as a copy first, or leave without saving."
              : "This email has changes that aren't saved. Save it as a draft first, or leave without saving."}
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setDiscardPrompt(null)}>Stay</Button>
          <Button
            variant="secondary"
            onClick={async () => {
              const next = discardPrompt;
              const saved = await saveDraft({ asCopy: Boolean(draft && !draftEditable) });
              if (saved) {
                setDiscardPrompt(null);
                next?.();
              }
            }}
            loading={draftSaving}
          >
            {draft && !draftEditable ? "Save as my copy" : "Save draft"}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              const next = discardPrompt;
              setDiscardPrompt(null);
              clearRecoveryCopy(browserStorage());
              next?.();
            }}
          >
            Leave without saving
          </Button>
        </ModalFooter>
      </Modal>

      <Modal open={templateManagerOpen} onClose={() => !templateSaving && setTemplateManagerOpen(false)} title="Manage email templates" size="md">
        <ModalBody>
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--gray-200)] bg-[var(--gray-50)] p-4">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <Input
                  label={editingTemplateId ? "Template name" : "New template name"}
                  value={templateName}
                  onChange={(event) => setTemplateName(event.target.value)}
                  placeholder="e.g. Monthly product update"
                />
                <Button onClick={saveTemplate} loading={templateSaving}>
                  {editingTemplateId ? (channel === "text" ? "Update with current text" : "Update with current email") : (channel === "text" ? "Save current text" : "Save current email")}
                </Button>
              </div>
              {editingTemplateId && (
                <button
                  type="button"
                  onClick={() => { setEditingTemplateId(""); setTemplateName(""); }}
                  className="mt-2 text-xs font-semibold text-[var(--color-brand-700)] hover:underline"
                >
                  Save as a new template instead
                </button>
              )}
              <p className="mt-2 text-xs text-[var(--color-text-tertiary)]">{channel === "text" ? "Saves the current text as a text template." : "Saves the current subject, formatting, links, images, GIFs, and dividers."}</p>
            </div>

            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">Saved templates</p>
              {templates.length === 0 ? (
                <p className="rounded-lg border border-dashed border-[var(--gray-300)] px-4 py-6 text-center text-sm text-[var(--color-text-tertiary)]">No templates saved yet.</p>
              ) : (
                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {templates.map((template) => (
                    <div key={template.id} className="rounded-lg border border-[var(--gray-200)] bg-[var(--color-background-primary)] px-3 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-[var(--color-text-primary)]"><span className="truncate">{template.name}</span><Badge variant={template.channel === "text" ? "info" : "default"}>{template.channel === "text" ? "Text" : "Email"}</Badge></p>
                          <p className="mt-0.5 truncate text-xs text-[var(--color-text-secondary)]">{template.channel === "text" ? String(template.body || "").slice(0, 70) : template.subject || "No subject"}</p>
                        </div>
                        {pendingTemplateDeleteId !== template.id && (
                          <div className="flex shrink-0 items-center gap-2">
                            <button type="button" onClick={() => { loadTemplate(template.id); setTemplateManagerOpen(false); }} className="text-xs font-semibold text-[var(--color-brand-700)] hover:underline">Use</button>
                            <button type="button" onClick={() => { loadTemplate(template.id); setEditingTemplateId(template.id); setTemplateName(template.name); }} className="text-xs font-semibold text-[var(--color-text-secondary)] hover:underline">Edit</button>
                            <button type="button" onClick={() => setPendingTemplateDeleteId(template.id)} className="text-xs font-semibold text-red-600 hover:underline">Delete</button>
                          </div>
                        )}
                      </div>
                      {pendingTemplateDeleteId === template.id && (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-800">
                          <span>Delete this template permanently?</span>
                          <span className="flex items-center gap-2">
                            <button type="button" onClick={() => setPendingTemplateDeleteId("")} className="font-semibold hover:underline">Keep</button>
                            <button type="button" onClick={() => deleteTemplate(template)} className="rounded-md bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700">Delete</button>
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setTemplateManagerOpen(false)} disabled={templateSaving}>Done</Button>
        </ModalFooter>
      </Modal>

      <Modal
        open={reviewOpen}
        onClose={() => !sending && setReviewOpen(false)}
        title={channel === "both" ? "Review email and text" : channel === "text" ? (scheduleMode === "later" ? "Review scheduled text" : "Review text before sending") : scheduleMode === "later" ? "Review scheduled email" : "Review email before sending"}
        size="md"
      >
        <ModalBody>
          <div className="max-h-[85dvh] space-y-4 overflow-y-auto text-sm">
            {usesText && <TextReview estimate={textEstimate} body={textBody} scheduled={scheduleMode === "later" ? `${new Date(scheduledLocal).toLocaleString()} (${timezone})` : null} ticked={textTicked} onTick={setTextTicked} audienceLabel={selection ? selectionName : "Choose audience"} />}
            {usesEmail && <>
            {channel === "both" && <h3 className="border-t border-[var(--gray-200)] pt-3 text-[13px] font-semibold text-[var(--color-text-primary)]">Email</h3>}
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--gray-200)] bg-[var(--gray-50)] p-4 sm:grid-cols-3">
              <div><p className="text-xs text-[var(--color-text-tertiary)]">Matched</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{estimate?.matched.toLocaleString()}</p></div>
              <div><p className="text-xs text-[var(--color-text-tertiary)]">Recipients</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{estimate?.will_receive.toLocaleString()} eligible</p></div>
              <div><p className="text-xs text-[var(--color-text-tertiary)]">Unsubscribed</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{estimate?.opted_out.toLocaleString()}</p></div>
              <div><p className="text-xs text-[var(--color-text-tertiary)]">No valid email</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{estimate?.no_contact.toLocaleString()}</p></div>
              <div><p className="text-xs text-[var(--color-text-tertiary)]">Duplicate email</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{estimate?.duplicate.toLocaleString()}</p></div>
              {/* #4959: a list send reaches everyone on the list, so there is no marketing-agreement line. */}
              {selection?.type !== "list" && <div><p className="text-xs text-[var(--color-text-tertiary)]">Didn't agree to marketing</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{Number(estimate?.no_consent || 0).toLocaleString()}</p></div>}
              <div><p className="text-xs text-[var(--color-text-tertiary)]">Do not contact or bounced</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{Number(estimate?.blocked || 0).toLocaleString()}</p></div>
              <div><p className="text-xs text-[var(--color-text-tertiary)]">Staff and test</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{Number(estimate?.internal || 0).toLocaleString()}</p></div>
              <div><p className="text-xs text-[var(--color-text-tertiary)]">Reached the goal</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{Number(estimate?.goal_reached || 0).toLocaleString()}</p></div>
              {listRowLines(estimate).map((line) => (
                <div key={line.key}><p className="text-xs text-[var(--color-text-tertiary)]">{line.label} (never sent)</p><p className="mt-1 font-semibold text-[var(--color-text-primary)]">{line.count.toLocaleString()}</p></div>
              ))}
              <div className="col-span-2 sm:col-span-3"><p className="text-xs text-[var(--color-text-tertiary)]">Audience</p><p className="mt-1 font-medium text-[var(--color-text-primary)]">{audienceLabel}</p></div>
              <div className="col-span-2 sm:col-span-3"><p className="text-xs text-[var(--color-text-tertiary)]">When</p><p className="mt-1 font-medium text-[var(--color-text-primary)]">{scheduleMode === "later" ? `${new Date(scheduledLocal).toLocaleString()} (${timezone})` : "As soon as the delivery worker claims it"}</p></div>
            </div>
            <div><p className="text-xs text-[var(--color-text-tertiary)]">From</p><p className="font-medium">{fromOption ? `${fromOption.from_name} <${fromOption.from_email}>` : `${ADMIN_EMAIL_SENDER.name} <${ADMIN_EMAIL_SENDER.address}>`} · replies to {fromOption?.reply_to || "noreply@usemingla.com"}</p></div>
            <div><p className="text-xs text-[var(--color-text-tertiary)]">Subject</p><p className="font-medium">{subject}</p></div>
            {audienceNote && <p className="text-xs text-amber-700" role="status">{audienceNote}</p>}
            {/* #4959 (Seth decision 2): Everyone, or over 1,000 people, needs the exact count ticked; the server checks it. */}
            {tickNeeded && (
              <label className="flex items-start gap-2.5 text-sm text-[var(--color-text-primary)]" data-count-tick>
                <input type="checkbox" className="mt-0.5 h-[18px] w-[18px]" checked={countTicked} onChange={(e) => setCountTicked(e.target.checked)} />
                <span>I checked the count: send to <b>{Number(estimate?.will_receive || 0).toLocaleString()}</b> people.</span>
              </label>
            )}
            <p className="text-xs text-[var(--color-text-secondary)]">Every matching recipient is snapshotted before delivery. The worker retries temporary failures without creating duplicate provider sends.</p>
            </>}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setReviewOpen(false)} disabled={sending}>Go back</Button>
          <Button
            icon={scheduleMode === "later" ? CalendarClock : Send}
            onClick={confirmCampaign}
            loading={sending}
            disabled={(usesEmail && tickNeeded && !countTicked) || (usesText && (textTicks(textEstimate).needed && !textTicked)) || textLockedForMe}
          >
            {channel === "both"
              ? (scheduleMode === "later" ? "Schedule both" : "Send both")
              : channel === "text"
                ? (scheduleMode === "later" ? "Schedule texts" : "Send texts")
                : (scheduleMode === "later" ? "Schedule email" : "Queue email")}
          </Button>
        </ModalFooter>
      </Modal>

      {/* #4959 §8.4, §8.5: the play / audience sheet and the list sheet. */}
      {sheet?.kind === "play" && <PlaySheet
        open
        mode={sheet?.mode || "new"}
        kind={sheet?.sheetKind || "play"}
        item={sheet?.item || null}
        data={audiences}
        callEdgeFunction={callEdgeFunction}
        facets={facets}
        languages={metadata.languages}
        onClose={() => setSheet(null)}
        onChanged={(theirs) => setSheet((current) => (current ? { ...current, item: theirs } : current))}
        onSaved={async (row, { restored } = {}) => {
          setSheet(null);
          addToast({ variant: "success", title: restored ? "Restored as a new revision" : row.kind === "play" ? "Play saved" : "Audience saved" });
          await loadAudiences();
          loadCounts();
          setCountTicked(false);
          setChips([]);
          setAudienceNote(null);
          setSelection({ type: "saved", id: row.id, revision: row.revision, name: row.name, kind: row.kind });
        }}
      />}
      {sheet?.kind === "list" && <ListSheet
        open
        mode={sheet?.listMode || "paste"}
        uploaderName={myEmail}
        onClose={() => { setSheet(null); void loadAudiences(); }}
        onSaved={async (list, result) => {
          setSheet(null);
          // #4959: everyone with a valid email is now on the list (new people added to People and the pipeline).
          addToast({ variant: "success", title: `List saved: ${Number(list?.matched || 0).toLocaleString()} people`, description: Number(list?.added) > 0 ? `${Number(list.added).toLocaleString()} new people added to People` : undefined });
          if (Number(result?.failed_total) > 0) {
            addToast({ variant: "warning", title: `${Number(result.failed_total).toLocaleString()} rows couldn't be added`, description: "Rebuild the list to try them again." });
          }
          if (result?.refresh_error) {
            addToast({ variant: "warning", title: "The new people take up to a minute to count", description: "Wait a minute before you send, so the count includes them." });
          }
          await loadAudiences();
          loadCounts();
          setCountTicked(false);
          setChips([]);
          setAudienceNote(null);
          if (list?.id) setSelection({ type: "list", id: list.id, revision: list.revision, name: list.name, kind: "list" });
        }}
      />}
      <Modal
        open={confirmAction !== null}
        onClose={() => !confirmBusy && setConfirmAction(null)}
        title={confirmAction?.action === "rebuild" ? "Rebuild list" : "Archive"}
        size="sm"
      >
        <ModalBody>
          <p className="text-sm text-[var(--color-text-secondary)]">
            {confirmAction?.action === "rebuild"
              ? `Rebuild “${confirmAction?.item.name}”? It re-matches the same rows against People today. Emails already sent are not affected.`
              : `Archive “${confirmAction?.item.name}”? It leaves the picker. You can restore it from Archived.`}
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setConfirmAction(null)} disabled={confirmBusy}>Cancel</Button>
          <Button variant={confirmAction?.action === "rebuild" ? "primary" : "danger"} onClick={() => void runConfirm()} loading={confirmBusy}>
            {confirmAction?.action === "rebuild" ? "Rebuild" : "Archive"}
          </Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}
