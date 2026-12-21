/**
 * #4969 — the colours the shared chat media pieces (GIF picker, GIF bubble,
 * file card) draw with. Each app passes its own tokens: Explorer's dark chat
 * tokens, Host's designSystem colours. Props only (I-MOR-0827-PACKAGE-ISOLATION).
 */
export interface ChatMediaPalette {
  /** Main text. */
  text: string;
  /** Secondary text (sizes, hints, "via GIPHY"). */
  textSoft: string;
  /** Card and tile background. */
  surface: string;
  /** Inset fill (search field, shimmer tiles, buttons). */
  control: string;
  /** Hairline borders. */
  line: string;
  /**
   * The chat's own highlight (upload progress, my file card's rim): a chat
   * token, never a brand theme accent (those draw through the gradient
   * helpers, issue #1023), so it is not called `accent`.
   */
  highlight: string;
  /** Error text and rims. */
  error: string;
}
