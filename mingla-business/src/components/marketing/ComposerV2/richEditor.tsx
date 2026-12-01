/**
 * pell-rich-editor platform shim — WEB side (and default fallback).
 *
 * ORCH-0891 [Marketing Hub Premium Composer + Desktop Power Features +
 * Mobile Polish] M1 — Tiptap-backed web composer.
 *
 * # What this file does
 * Replaces the ORCH-0889 Wave-1 textarea (and its predecessor ORCH-0886
 * placeholder) with a Tiptap-backed editor that renders chips as styled
 * pills exactly like native pell. Operators on web get pixel-precise chip
 * rendering, atomic chip backspace, B/I/Link formatting via toolbar AND
 * ⌘B/⌘I/⌘K keyboard shortcuts (Tiptap StarterKit + Link extension wire
 * these automatically — no manual keymap needed).
 *
 * Native (iOS / Android) is bit-identical to pre-ORCH-0891 — Metro
 * resolves `./richEditor.native.ts` (real pell SDK) on
 * `Platform.OS !== "web"`. This file is web-only.
 *
 * # SPEC §3.5.1 contract
 * - Tiptap editor with StarterKit + Link + EventChip + PersonalizationChip
 *   custom nodes.
 * - Chips emit DOM matching `composerChipHtml.ts` class names — pixel
 *   parity with native pell guaranteed by reusing the same CSS string
 *   injected via a `<style>` tag.
 * - Atomic chip backspace via the verbatim
 *   `COMPOSER_CHIP_BACKSPACE_HANDLER_JS` script (library-agnostic DOM
 *   handler — see I-CHIP-BACKSPACE-VIA-DOM-HANDLER).
 * - Imperative ref API preserved byte-for-byte vs native pell
 *   (`commandDOM`, `insertHTML`, `setContentHTML`, `sendAction`,
 *   `insertLink`).
 * - SSR safety: no `window` / `document` references at module-load.
 *   The Tiptap React hook only runs inside `useEditor` which is
 *   client-side React after hydration.
 *
 * # body_html / token-string round-trip
 * Tiptap emits HTML via `editor.getHTML()`. The host
 * `ComposerV2Editor.handleBodyHtmlChange` then calls
 * `htmlToTokenString(html)` → token string for storage. The token-string
 * form is byte-identical to what native pell produces because Tiptap
 * chip nodes emit `<span class="mingla-event-chip" data-event-id="...">`
 * + `<span class="mingla-personalization-chip" data-token="...">` —
 * matching native pell exactly. `htmlToTokenString` recognizes both.
 *
 * # Invariants honoured
 * - **I-TIPTAP-WEB-ONLY** — `@tiptap/*` imports live in `.web.tsx` only;
 *   Metro never resolves these on native. CI gate
 *   `orch-0891-no-tiptap-in-native-bundle.mjs` enforces.
 * - **I-CHIP-DOM-CONTRACT** — chip nodes emit canonical class names +
 *   data-* attributes; CSS string from `composerChipHtml.ts` is the
 *   visual contract.
 * - **I-CHIP-BACKSPACE-VIA-DOM-HANDLER** — atomic delete reuses the
 *   existing DOM handler verbatim (no Tiptap keymap reimplementation).
 *
 * Per SPEC_ORCH-0891 §3.5.1.
 */

import React, { useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Link } from "@tiptap/extension-link";
import Underline from "@tiptap/extension-underline";

import {
  COMPOSER_CHIP_BACKSPACE_HANDLER_JS,
  COMPOSER_CHIP_CSS,
} from "./composerChipHtml";
import { type EventChipSize } from "./tiptapNodes/EventChip.web";
import { EventChipWithResize } from "./tiptapNodes/EventChipResizable.web";
import { EmailImage } from "./tiptapNodes/EmailImage.web";
import { isMarketingEmailImageUrl } from "../../../services/marketing/emailImageToken";
import { PersonalizationChip } from "./tiptapNodes/PersonalizationChip.web";
import { color } from "../../../constants/designSystem";

/**
 * Subset of pell's `editorStyle` prop we honor. The native pell side has
 * iframe-level CSS we don't need on Tiptap; CSS comes in via the injected
 * `<style>` tag.
 */
interface RichEditorEditorStyle {
  backgroundColor?: string;
  color?: string;
  placeholderColor?: string;
  contentCSSText?: string;
}

export interface RichEditorProps {
  /** Initial HTML seed (token string OR pell-emitted HTML — both work). */
  initialContentHTML?: string;
  /** Called once after the editor mounts. */
  editorInitializedCallback?: () => void;
  /** Called on every editor change with the current HTML. */
  onChange?: (value: string) => void;
  placeholder?: string;
  /** Pell native compatibility prop — no-op on Tiptap. */
  useContainer?: boolean;
  /**
   * NATIVE-ONLY. pell's WebView collapses to zero height under `flex:1`, so it
   * genuinely needs a pixel height; Tiptap is flex-bounded by CSS and needs
   * none. #2262 keeps the prop in the shared type for native parity, but this
   * file NEITHER destructures NOR consumes it — putting a number back on the
   * web wrapper is what created the 23px strip.
   */
  initialHeight?: number;
  style?: StyleProp<ViewStyle>;
  editorStyle?: RichEditorEditorStyle;
  disabled?: boolean;
  /**
   * #2262 10.10 — WEB ONLY. Fires with the live mark state of the current
   * selection so the toolbar's B / I / U / link glyphs can render an active
   * treatment that is actually reachable.
   *
   * There is deliberately no native counterpart. `COMPOSER_SELECTION_TRACKER_JS`
   * saves the live Range into the pell WebView's own `window` and posts NOTHING
   * back to React Native — there is no `postMessage`, no `onMessage`, no channel
   * of any kind. Rendering an active fill on native would therefore be a state
   * that can never fire, which is the UI form of the "checks that carry no
   * information" bug class. The native selection channel is its own work item;
   * until it lands, native renders NO active affordance at all.
   */
  onFormatStateChange?: (state: RichEditorFormatState) => void;
}

/** #2262 10.10 — the live mark state of the selection. Web only. */
export interface RichEditorFormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  link: boolean;
}

/**
 * Hook for parsing chip HTML and inserting via Tiptap commands when the
 * caller hands us a chip span. Falls back to `insertContent` raw-HTML for
 * non-chip fragments (e.g., `insertLink` output).
 */
function insertChipOrHtml(editor: Editor, html: string): void {
  // #4656 — a photo. Its own node, so Tiptap keeps it (raw <img> is dropped).
  const imageMatch = html.match(/<img\b[^>]*?\bdata-image-src="([^"]+)"[^>]*>/i);
  if (imageMatch !== null && imageMatch[1] !== undefined) {
    const src = imageMatch[1].replace(/&amp;/g, "&");
    if (isMarketingEmailImageUrl(src)) {
      editor.chain().focus().insertContent({ type: "emailImage", attrs: { src } }).run();
    }
    return;
  }
  // Event chip — capture data-event-id, data-cta, data-size, title.
  //
  // ORCH-0891 M1 fix: use GREEDY match `[\s\S]*` (not lazy `[\s\S]*?`) for
  // the inner content. The event chip HTML wraps the title alongside a
  // nested `<span class="mingla-chip-glyph">▣</span>` — a lazy outer-span
  // match stops at the FIRST `</span>` (the inner glyph's closing tag)
  // and drops the title entirely, leaving the chip rendering as just the
  // ▣ glyph. Greedy + the trailing `</span>` anchor + optional whitespace/
  // `&nbsp;` suffix captures the OUTER span correctly.
  const eventMatch = html.match(
    /<span\b[^>]*?\bdata-event-id="([0-9a-f-]+)"(?:[^>]*?\bdata-cta="([a-z]+)")?(?:[^>]*?\bdata-size="(compact|medium|large)")?[^>]*>([\s\S]*)<\/span>/i,
  );
  if (eventMatch !== null && eventMatch[1] !== undefined) {
    const eventId = eventMatch[1];
    const cta = (eventMatch[2] as "tickets" | "rsvp" | "details" | undefined) ?? "tickets";
    const size = (eventMatch[3] as EventChipSize | undefined) ?? "medium";
    // Extract title — strip nested <span class="mingla-chip-glyph">▣</span>
    // and any other tags; preserve plain text.
    const innerRaw = eventMatch[4] ?? "";
    const title = innerRaw.replace(/<[^>]+>/g, "").replace(/▣/g, "").trim();
    editor.chain().focus().insertContent({
      type: "eventChip",
      attrs: { eventId, cta, size, title },
    }).insertContent(" ").run();
    return;
  }
  // Personalization chip — capture data-token. Lazy match is safe here
  // because the personalization chip HTML has NO nested spans (the inner
  // text is just the token name, no glyph).
  const tokenMatch = html.match(
    /<span\b[^>]*?\bdata-token="([a-z_]+)"[^>]*>[\s\S]*?<\/span>/i,
  );
  if (tokenMatch !== null && tokenMatch[1] !== undefined) {
    const token = tokenMatch[1];
    editor.chain().focus().insertContent({
      type: "personalizationChip",
      attrs: { token },
    }).insertContent(" ").run();
    return;
  }
  // Not a chip — strip trailing &nbsp; and insert as raw HTML. This path
  // handles `insertLink` output (`<a href="…">…</a>`) plus any future
  // ad-hoc HTML insertion the imperative caller hands us.
  const trimmed = html.replace(/&nbsp;$/, " ");
  editor.chain().focus().insertContent(trimmed).run();
}

/**
 * Imperative API the ref-holder uses. Mirrors `richEditor.native.ts` pell
 * API surface byte-for-byte so `ComposerV2Editor` doesn't branch on
 * platform when calling the editor.
 */
export interface RichEditorHandle {
  commandDOM: (js: string) => void;
  insertHTML: (html: string) => void;
  setContentHTML: (html: string) => void;
  sendAction: (action: string, name?: string, value?: unknown) => void;
  insertLink: (text: string, url: string) => void;
}

// ─── Module-level CSS injection (idempotent) ───────────────────────────

let cssInjected = false;
function ensureChipCssInjected(): void {
  if (cssInjected) return;
  if (typeof document === "undefined") return; // SSR safety
  const STYLE_ID = "mingla-composer-chip-css";
  if (document.getElementById(STYLE_ID) !== null) {
    cssInjected = true;
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.innerHTML = COMPOSER_CHIP_CSS;
  document.head.appendChild(style);
  cssInjected = true;
}

let backspaceHandlerInstalled = false;
function ensureBackspaceHandlerInstalled(): void {
  if (backspaceHandlerInstalled) return;
  if (typeof document === "undefined") return; // SSR safety
  // The handler script is idempotent internally (guards on
  // `window.__minglaChipBackspaceInstalled` flag), so re-running is safe.
  // We just don't want to inject the <script> tag twice.
  const SCRIPT_ID = "mingla-composer-chip-backspace-handler";
  if (document.getElementById(SCRIPT_ID) !== null) {
    backspaceHandlerInstalled = true;
    return;
  }
  const script = document.createElement("script");
  script.id = SCRIPT_ID;
  script.textContent = COMPOSER_CHIP_BACKSPACE_HANDLER_JS;
  document.body.appendChild(script);
  backspaceHandlerInstalled = true;
}

// ─── Component ─────────────────────────────────────────────────────────

/**
 * Web RichEditor. Tiptap-backed.
 *
 * Exported as a forwardRef-class wrapper because the imperative API
 * matches pell's class-component shape. Internally uses Tiptap's
 * `useEditor` hook + `EditorContent` view.
 */
export const RichEditor = React.forwardRef<RichEditorHandle, RichEditorProps>(
  function RichEditor(props, ref): React.ReactElement {
    const {
      initialContentHTML,
      editorInitializedCallback,
      onChange,
      placeholder,
      style,
      editorStyle,
      disabled,
      onFormatStateChange,
    } = props;

    const initialFiredRef = useRef(false);

    // Inject chip CSS + atomic backspace handler ONCE per session (both
    // are guarded by module-level flags + DOM presence checks).
    useEffect(() => {
      ensureChipCssInjected();
      ensureBackspaceHandlerInstalled();
    }, []);

    // Memoize initial content so Tiptap doesn't re-mount the editor on
    // every parent render. The ComposerV2Editor passes `initialContentHtml`
    // as a useMemo([]) value — already stable — but we double-guard here.
    const initialContent = useMemo(
      () => initialContentHTML ?? "",
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [],
    );

    const editor = useEditor({
      // StarterKit gives us: paragraph, text, bold, italic, history (undo/redo),
      // and the default keymap (⌘B / ⌘I / ⌘Z / ⌘⇧Z). Disable extensions
      // we don't need on email composer (heading / codeBlock / blockquote /
      // horizontalRule).
      extensions: [
        StarterKit.configure({
          heading: false,
          codeBlock: false,
          blockquote: false,
          horizontalRule: false,
        }),
        // Tiptap StarterKit ships Bold + Italic but NOT Underline. The U
        // pill in the toolbar (and Cmd/Ctrl+U keymap, bound automatically
        // by this extension) require it to be registered explicitly.
        Underline,
        Link.configure({
          openOnClick: false,
          HTMLAttributes: {},
        }),
        // M2: EventChipWithResize extends the base EventChip with a
        // ReactNodeViewRenderer that mounts the S/M/L size picker on
        // hover/focus. Serialization (getHTML) still uses the base
        // node's renderHTML — round-trip through htmlToTokenString
        // unaffected. Per SPEC §3.5.5 + DESIGN_SPEC §6.
        EventChipWithResize,
        // #4656 — photos in the email (block atom; see EmailImage.web.ts).
        EmailImage,
        PersonalizationChip,
      ],
      content: initialContent,
      editable: !disabled,
      autofocus: false,
      // Tiptap calls onUpdate whenever the document changes (typing,
      // formatting, programmatic edits via `editor.commands.*`).
      onUpdate: ({ editor: e }): void => {
        onChange?.(e.getHTML());
      },
      // Fire editorInitializedCallback once after Tiptap is ready.
      onCreate: (): void => {
        if (initialFiredRef.current) return;
        initialFiredRef.current = true;
        editorInitializedCallback?.();
      },
      editorProps: {
        attributes: {
          class: "mingla-composer-editor",
          // ARIA labels for screen reader compatibility per design-spec §11.
          "aria-label": "Email body",
          // Placeholder support — Tiptap renders the placeholder via CSS
          // pseudo-element. Per `editorProps.attributes.data-placeholder`
          // pattern (the placeholder Tiptap extension would do this, but
          // we keep dependencies minimal — the placeholder shows via
          // `[data-placeholder]::before` in the existing chip CSS).
          "data-placeholder": placeholder ?? "Write your message…",
        },
      },
    });

    // Update editable state if the prop changes.
    useEffect(() => {
      if (editor === null) return;
      editor.setEditable(!disabled);
    }, [editor, disabled]);

    // Expose imperative API matching native pell.
    useImperativeHandle(
      ref,
      (): RichEditorHandle => ({
        // No-op on web. Pell uses commandDOM to inject CSS/JS into its
        // iframe; Tiptap's editor root has direct DOM access via
        // `editor.view.dom`. The ComposerV2Editor host calls commandDOM
        // twice on init to inject chip CSS + backspace handler — both
        // are already injected by this file's module-level guards.
        commandDOM: (_js: string): void => {
          return;
        },

        // Insert HTML — recognize chip markers and call Tiptap's
        // commands to insert the typed nodes, OR fall back to raw HTML
        // for non-chip content.
        insertHTML: (html: string): void => {
          if (editor === null) return;
          insertChipOrHtml(editor, html);
        },

        // Replace the entire editor content.
        setContentHTML: (html: string): void => {
          if (editor === null) return;
          editor.commands.setContent(html, { emitUpdate: true });
        },

        // Map pell action constants to Tiptap commands.
        sendAction: (action: string, _name?: string, _value?: unknown): void => {
          if (editor === null) return;
          switch (action) {
            case "bold":
              editor.chain().focus().toggleBold().run();
              return;
            case "italic":
              editor.chain().focus().toggleItalic().run();
              return;
            case "underline":
              editor.chain().focus().toggleUnderline().run();
              return;
            // Other actions (heading, list, sub/superscript, etc.):
            // graceful no-op. Composer doesn't expose them in V1.
            default:
              if (__DEV__) {
                // eslint-disable-next-line no-console
                console.warn(`[RichEditor.web] sendAction("${action}") not implemented; ignoring.`);
              }
              return;
          }
        },

        // Insert a link span. `text` may be empty (caller didn't supply
        // selection text) — fall back to URL display in that case.
        insertLink: (text: string, url: string): void => {
          if (editor === null) return;
          const safeText = text.length > 0 ? text : url;
          editor
            .chain()
            .focus()
            .insertContent({
              type: "text",
              text: safeText,
              marks: [{ type: "link", attrs: { href: url } }],
            })
            .run();
        },
      }),
      [editor],
    );

    const textColor = editorStyle?.color ?? color.textStrong;
    const backgroundColor = editorStyle?.backgroundColor ?? "transparent";

    // #2262 RC-2 layer 3 — the CLICK BACKSTOP, and it is only a backstop.
    //
    // With the `.mingla-composer-editor` box contract in `composerChipHtml.ts`
    // the editable fills its box, so native browser hit-testing puts the caret
    // on the CORRECT line for free and this listener never fires. It exists for
    // the residual case where a click lands on the wrapper's own box (a
    // sub-pixel edge, a future style regression) — and it returns early the
    // moment the click was already inside `.ProseMirror`, because
    // `focus("end")` always jams the caret to the END of the document, which is
    // wrong when the operator clicked between two paragraphs. `scrollIntoView:
    // false` stops the box jumping under the pointer.
    const hostRef = useRef<View>(null);
    useEffect(() => {
      if (Platform.OS !== "web" || editor === null) return;
      const node = hostRef.current as unknown as HTMLElement | null;
      if (node === null) return;
      const onClick = (ev: MouseEvent): void => {
        const target = ev.target as HTMLElement | null;
        if (target !== null && typeof target.closest === "function") {
          if (target.closest(".ProseMirror") !== null) return;
        }
        editor.commands.focus("end", { scrollIntoView: false });
      };
      node.addEventListener("click", onClick);
      return () => {
        node.removeEventListener("click", onClick);
      };
    }, [editor]);

    // #2262 10.10 — publish the live mark state. Tiptap re-evaluates
    // `isActive` against the CURRENT selection, so subscribing to both
    // `selectionUpdate` (caret moved) and `transaction` (a mark toggled without
    // the selection moving) is what makes a Cmd+B with no cursor movement show
    // up on the glyph.
    useEffect(() => {
      if (Platform.OS !== "web" || editor === null) return;
      if (onFormatStateChange === undefined) return;
      const publish = (): void => {
        onFormatStateChange({
          bold: editor.isActive("bold"),
          italic: editor.isActive("italic"),
          underline: editor.isActive("underline"),
          link: editor.isActive("link"),
        });
      };
      publish();
      editor.on("selectionUpdate", publish);
      editor.on("transaction", publish);
      return () => {
        editor.off("selectionUpdate", publish);
        editor.off("transaction", publish);
      };
    }, [editor, onFormatStateChange]);

    // RN-web maps `View` to `<div>`. Tiptap's EditorContent is a React
    // component that renders a contenteditable div. We wrap it in a
    // View so RN style props (height, border, etc.) compose normally.
    // The injected chip CSS is global, so chips render correctly inside
    // EditorContent without per-instance styling.
    //
    // Web-only style props (`color`, `minHeight` via React inline-style)
    // are honored on RN-web. The View's `style` prop accepts both RN
    // styles and web CSS — RN-web's stylesheet flattening handles it.
    return (
      <View
        ref={hostRef}
        style={[styles.host, { backgroundColor }, style]}
        testID="composer-web-body-tiptap"
      >
        {Platform.OS === "web" && editor !== null ? (
          // #2262 — the wrapper is a FLEX COLUMN and nothing else. No height,
          // no padding, no type metrics: every one of those now lives on
          // `.mingla-composer-editor` / `.ProseMirror` in `composerChipHtml.ts`,
          // because `EditorContent` appends the contenteditable INTO this node
          // and anything set here lands on the container the operator cannot
          // type into.
          <EditorContent
            editor={editor}
            style={
              {
                display: "flex",
                flexDirection: "column",
                flex: "1 1 auto",
                minHeight: 0,
                // INHERITED text colour only. Deliberately not a box property:
                // `padding` / `minHeight` / `fontSize` / `lineHeight` all moved
                // onto the contenteditable in `composerChipHtml.ts`, and putting
                // any of them back here re-creates the 23px strip.
                color: textColor,
              } as React.CSSProperties
            }
          />
        ) : null}
      </View>
    );
  },
);
RichEditor.displayName = "RichEditor";

// ─── Styles ────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  // #2262 — the host claims the space its parent gives it and bounds the
  // editable, instead of declaring a height of its own. `minHeight: 0` is the
  // axis-scoped bound I-AXIS-SCOPED-FLEX (#1501) requires on every flexed axis.
  //
  // The border/radius/fill are dropped: under the new model this View sits
  // INSIDE the composer sheet, which owns the single visible boundary. A second
  // bordered box inside the first is the "four separately-bordered objects"
  // stack the design contract removes.
  host: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },
});

// ─── pell-rich-editor `actions` constants (verbatim copy) ──────────────

/**
 * Exact copy of pell-rich-editor's `actions` constants enum (from
 * node_modules/react-native-pell-rich-editor/src/const.js). Keep verbatim —
 * string values are stable and consumers reference them through
 * `actions.setBold` etc. The web `sendAction` only acts on `bold` and
 * `italic` (Tiptap's built-in toggles); other actions fall to graceful
 * no-op.
 */
export const actions = {
  content: "content",
  updateHeight: "UPDATE_HEIGHT",
  setBold: "bold",
  setItalic: "italic",
  setUnderline: "underline",
  heading1: "heading1",
  heading2: "heading2",
  heading3: "heading3",
  heading4: "heading4",
  heading5: "heading5",
  heading6: "heading6",
  insertLine: "line",
  setParagraph: "paragraph",
  removeFormat: "removeFormat",
  alignLeft: "justifyLeft",
  alignCenter: "justifyCenter",
  alignRight: "justifyRight",
  alignFull: "justifyFull",
  insertBulletsList: "unorderedList",
  insertOrderedList: "orderedList",
  checkboxList: "checkboxList",
  insertLink: "link",
  insertText: "text",
  insertHTML: "html",
  insertImage: "image",
  insertVideo: "video",
  fontSize: "fontSize",
  fontName: "fontName",
  setSubscript: "subscript",
  setSuperscript: "superscript",
  setStrikethrough: "strikeThrough",
  setHR: "horizontalRule",
  indent: "indent",
  outdent: "outdent",
  undo: "undo",
  redo: "redo",
  code: "code",
} as const;

// Re-export for ComposerV2Editor's ref-type annotation.
//
// Native side (`richEditor.native.ts`) re-exports the class component from
// `react-native-pell-rich-editor`. Web side exports a forwardRef component.
// Both satisfy the consumer's `useRef<RichEditor>` because forwardRef
// returns an exotic component whose ref-handle type IS RichEditorHandle.
// Consumer's existing ref type `useRef<RichEditor>` is loosely-typed
// against the imperative API in practice — ComposerV2Editor only calls
// `richEditorRef.current?.commandDOM(...)` / `.insertHTML(...)` etc.,
// which both sides expose.
