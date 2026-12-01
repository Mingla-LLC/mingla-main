/**
 * #4656 — a photo in an email Blast, for the web (Tiptap) editor.
 *
 * Tiptap drops any HTML its schema has no node for, so without this node an
 * inserted photo vanished on web. It is a block atom (one photo, its own
 * line) that reads and writes the same `<img class="mingla-email-image"
 * data-image-src="…">` the native (pell) editor uses, so `htmlToTokenString`
 * turns either into `{{image:URL}}`. Only a URL the composer uploaded is kept
 * (`isMarketingEmailImageUrl`); anything else parses to nothing.
 */
import { Node, mergeAttributes } from "@tiptap/core";

import { isMarketingEmailImageUrl } from "../../../../services/marketing/emailImageToken";

export const EmailImage = Node.create({
  name: "emailImage",

  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: (el: HTMLElement): string | null => {
          const src = el.getAttribute("data-image-src") ?? el.getAttribute("src");
          return src !== null && isMarketingEmailImageUrl(src) ? src : null;
        },
        renderHTML: (attrs: { src: string | null }): Record<string, string> =>
          attrs.src === null ? {} : { "data-image-src": attrs.src, src: attrs.src },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "img.mingla-email-image",
        // A tag whose URL is not allowed never becomes a node.
        getAttrs: (el: HTMLElement | string) => {
          if (typeof el === "string") return false;
          const src = el.getAttribute("data-image-src") ?? el.getAttribute("src");
          return src !== null && isMarketingEmailImageUrl(src) ? null : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "img",
      mergeAttributes(HTMLAttributes, {
        class: "mingla-email-image",
        alt: "",
        contenteditable: "false",
      }),
    ];
  },
});
