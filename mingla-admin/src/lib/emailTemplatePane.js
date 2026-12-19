// Issue #4959 §5.6 — the Templates tab's pure helpers (TemplatesPane.jsx): the list for a search and a channel,
// and what a template opens in Write.

/** What a template opens in Write: an email template's subject and blocks, or a text template's words. */
export function templateDraft(template) {
  if (template.channel === "text") {
    return { key: `tpl-${template.id}`, subject: "", document: [], audience: { audienceMode: "none", channel: "text", text_body: String(template.body || "") } };
  }
  const blocks = Array.isArray(template.body_document)
    ? template.body_document
    : Array.isArray(template.body_document?.blocks) ? template.body_document.blocks : [];
  return { key: `tpl-${template.id}`, subject: template.subject || "", document: blocks, audience: { audienceMode: "none" } };
}

/** The list the left pane shows for a search and a channel. */
export function filterTemplates(templates, { query = "", channel = "all" } = {}) {
  const q = query.trim().toLowerCase();
  return templates
    .filter((t) => channel === "all" || (t.channel || "email") === channel)
    .filter((t) => !q || `${t.name} ${t.subject || ""} ${t.body || ""}`.toLowerCase().includes(q))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}
