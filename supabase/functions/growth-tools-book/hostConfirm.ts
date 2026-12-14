// #4847 M6 (S16.3, SC-34): the Confirm link in a booking reminder email.
//
// GET /functions/v1/growth-tools-book?confirm=<token>. No sign-in: the token is
// the proof. It is 64 hex characters, made once per reminder by
// booking_reminder_claim, and only its sha256 is stored. booking_host_confirm
// stamps the booking and ticks the host card's "Confirm the booking" step.
// The page says what happened in plain words and never echoes the token.
// It is a bare page (no doctype): full documents are built only by the email
// shell (ORCH-0785 shell-singleton gate), and this is not an email.
import { escapeHtml } from "../_shared/email/escape.ts";

export type ConfirmRpc = (
  args: { p_token: string },
) => Promise<{ ok: boolean; data: unknown }>;

const TOKEN = /^[0-9a-f]{64}$/;

function page(title: string, line: string, status: number): Response {
  const html =
    `<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${
      escapeHtml(title)
    }</title></head><body style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#F7F5F0;color:#111110;"><main style="max-width:520px;margin:12vh auto;padding:0 24px;"><h1 style="font-family:'Instrument Serif',Georgia,serif;font-weight:400;font-size:34px;line-height:1.1;margin:0 0 12px;">${
      escapeHtml(title)
    }</h1><p style="font-size:16px;line-height:1.5;margin:0;">${
      escapeHtml(line)
    }</p></main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function handleHostConfirm(
  token: string,
  rpc: ConfirmRpc,
): Promise<Response> {
  if (!TOKEN.test(token)) {
    return page(
      "This link does not work",
      "The link may be cut short. Reply to the reminder email and we will confirm your call.",
      400,
    );
  }
  const res = await rpc({ p_token: token });
  if (!res.ok) {
    return page(
      "We could not confirm just now",
      "Something on our side failed. Try the link again in a minute, or reply to the reminder email.",
      503,
    );
  }
  const out = (res.data ?? {}) as {
    ok?: boolean;
    reason?: string;
    first_name?: string;
  };
  if (out.ok !== true) {
    return out.reason === "not_upcoming"
      ? page(
        "This call is not coming up",
        "It was cancelled, moved or has already happened. Reply to the reminder email if that is wrong.",
        410,
      )
      : page(
        "This link does not work",
        "Reply to the reminder email and we will confirm your call.",
        404,
      );
  }
  const name = (out.first_name ?? "").trim();
  return page(
    "You're confirmed",
    `${
      name ? `Thanks, ${name}. ` : "Thanks. "
    }See you on the call. The calendar invite has the video link.`,
    200,
  );
}
