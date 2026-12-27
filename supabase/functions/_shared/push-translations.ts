// supabase/functions/_shared/push-translations.ts
//
// Server-side push notification translations.
// Push notifications are rendered by the OS outside the app,
// so they cannot use the client-side i18n system.
//
// Each notification type has a title/body template per language.
// Templates use {{variable}} placeholders filled at send time.

interface TranslationEntry {
  title: string;
  body: string;
}

type TranslationMap = Record<string, Record<string, TranslationEntry>>;

const translations: TranslationMap = {
  // ── Friend / pair requests ───────────────────────────────────────────────
  friend_request_received: {
    en: {
      title: "{{name}} wants to connect",
      body: "Tap to accept or pass.",
    },
    es: {
      title: "{{name}} quiere conectar contigo",
      body: "Toca para aceptar o pasar.",
    },
  },
  friend_request_accepted: {
    en: {
      title: "{{name}} accepted your request",
      body: "You're now connected — start planning together!",
    },
    es: {
      title: "{{name}} aceptó tu solicitud",
      body: "Ya están conectados — ¡empiecen a planear juntos!",
    },
  },
  pair_request_received: {
    en: {
      title: "{{name}} wants to pair with you",
      body: "Accept to discover experiences for each other.",
    },
    es: {
      title: "{{name}} quiere emparejarse contigo",
      body: "Acepta para descubrir experiencias el uno para el otro.",
    },
  },
  pair_request_accepted: {
    en: {
      title: "{{name}} accepted your pair request",
      body: "You're now paired — explore together!",
    },
    es: {
      title: "{{name}} aceptó tu solicitud de pareja",
      body: "Ya están emparejados — ¡exploren juntos!",
    },
  },

  // ── Pair activity ────────────────────────────────────────────────────────
  paired_user_saved_card: {
    en: {
      title: "{{name}} found something for you",
      body: 'They saved "{{cardName}}" — take a look.',
    },
    es: {
      title: "{{name}} encontró algo para ti",
      body: 'Guardó "{{cardName}}" — échale un vistazo.',
    },
  },
  paired_user_visited: {
    en: {
      title: "{{name}} visited a place",
      body: "{{name}} visited {{placeName}}",
    },
    es: {
      title: "{{name}} visitó un lugar",
      body: "{{name}} visitó {{placeName}}",
    },
  },

  // ── Collaboration ────────────────────────────────────────────────────────
  collaboration_invite_received: {
    en: {
      title: "{{name}} invited you",
      body: 'Join "{{sessionName}}" and start swiping together.',
    },
    es: {
      title: "{{name}} te invitó",
      body: 'Únete a "{{sessionName}}" y empiecen a deslizar juntos.',
    },
  },
  collaboration_invite_accepted: {
    en: {
      title: "{{name}} is in!",
      body: 'They joined "{{sessionName}}." Time to plan.',
    },
    es: {
      title: "¡{{name}} se unió!",
      body: 'Se unió a "{{sessionName}}." Hora de planear.',
    },
  },
  collaboration_invite_declined: {
    en: {
      title: "{{name}} can't make it",
      body: 'They passed on "{{sessionName}}." Invite someone else?',
    },
    es: {
      title: "{{name}} no puede",
      body: 'Pasó de "{{sessionName}}." ¿Invitar a alguien más?',
    },
  },

  // ── Messaging ────────────────────────────────────────────────────────────
  direct_message_received: {
    en: {
      title: "{{senderName}}",
      body: "{{messagePreview}}",
    },
    es: {
      title: "{{senderName}}",
      body: "{{messagePreview}}",
    },
  },
  board_message_received: {
    en: {
      title: "{{senderName}} in {{sessionName}}",
      body: "{{messagePreview}}",
    },
    es: {
      title: "{{senderName}} en {{sessionName}}",
      body: "{{messagePreview}}",
    },
  },
  board_message_mention: {
    en: {
      title: "{{senderName}} mentioned you",
      body: 'in "{{sessionName}}": {{messagePreview}}',
    },
    es: {
      title: "{{senderName}} te mencionó",
      body: 'en "{{sessionName}}": {{messagePreview}}',
    },
  },
  board_card_message: {
    en: {
      title: "{{senderName}} commented on {{cardName}}",
      body: "{{messagePreview}}",
    },
    es: {
      title: "{{senderName}} comentó en {{cardName}}",
      body: "{{messagePreview}}",
    },
  },

  // ── Calendar / reminders ─────────────────────────────────────────────────
  calendar_reminder_tomorrow: {
    en: {
      title: "Tomorrow: {{experienceName}}",
      body: "Don't forget — {{experienceName}} is tomorrow{{timeClause}}.",
    },
    es: {
      title: "Mañana: {{experienceName}}",
      body: "No olvides — {{experienceName}} es mañana{{timeClause}}.",
    },
  },
  calendar_reminder_today: {
    en: {
      title: "Today: {{experienceName}}",
      body: "Enjoy your experience{{timeClause}}!",
    },
    es: {
      title: "Hoy: {{experienceName}}",
      body: "¡Disfruta tu experiencia{{timeClause}}!",
    },
  },
  visit_feedback_prompt: {
    en: {
      title: "How was {{experienceName}}?",
      body: "Leave a quick review — it helps your future recommendations.",
    },
    es: {
      title: "¿Qué tal {{experienceName}}?",
      body: "Deja una reseña rápida — mejora tus futuras recomendaciones.",
    },
  },
  holiday_reminder: {
    en: {
      title: "Tomorrow is {{personName}}'s {{holidayName}}!",
      body: "Don't forget to plan something special.",
    },
    es: {
      title: "¡Mañana es el {{holidayName}} de {{personName}}!",
      body: "No olvides planear algo especial.",
    },
  },

  // ── Re-engagement / marketing ────────────────────────────────────────────
  // ── #4931: moments guests and buyers used to hear nothing about ──────────
  buyer_event_updated: {
    en: {
      title: "{{eventTitle}} has changed",
      body: "The host updated the details. Check the date, time and place before you go.",
    },
    es: {
      title: "{{eventTitle}} ha cambiado",
      body: "El anfitrión actualizó los detalles. Revisa la fecha, la hora y el lugar antes de ir.",
    },
  },
  installment_payment_failed: {
    en: {
      title: "Your payment didn't go through",
      body: "We couldn't take your payment for {{eventTitle}}. Open your booking to sort it out.",
    },
    es: {
      title: "Tu pago no se completó",
      body: "No pudimos cobrar tu pago de {{eventTitle}}. Abre tu reserva para resolverlo.",
    },
  },
  event_reminder_guest: {
    en: {
      title: "{{eventTitle}} is coming up",
      body: "It starts {{whenText}}. Your pass is in Mingla.",
    },
    es: {
      title: "{{eventTitle}} se acerca",
      body: "Tu pase está en Mingla. Revisa la hora y el lugar antes de salir.",
    },
  },
  ticket_from_friend: {
    en: {
      title: "{{friendName}} sent you a ticket",
      body: "{{eventTitle}}. Open Mingla to add it to your tickets.",
    },
    es: {
      title: "{{friendName}} te envió una entrada",
      body: "{{eventTitle}}. Abre Mingla para guardarla con tus entradas.",
    },
  },
  ticket_claimed_by_friend: {
    en: {
      title: "{{friendName}} has your ticket",
      body: "The ticket you sent for {{eventTitle}} is in their Mingla account.",
    },
    es: {
      title: "{{friendName}} ya tiene tu entrada",
      body: "La entrada que enviaste para {{eventTitle}} está en su cuenta de Mingla.",
    },
  },
  waitlist_spot_open: {
    en: {
      title: "A spot opened for {{eventTitle}}",
      body: "We're holding it for you for 24 hours. Get your ticket before it goes.",
    },
    es: {
      title: "Hay un lugar para {{eventTitle}}",
      body: "Te lo guardamos 24 horas. Consigue tu entrada antes de que se acabe.",
    },
  },
  venue_order_ready: {
    en: {
      title: "Your order is ready",
      body: "{{venueName}} has your order ready.",
    },
    es: {
      title: "Tu pedido está listo",
      body: "{{venueName}} ya tiene tu pedido.",
    },
  },
  venue_order_cancelled: {
    en: {
      title: "Your order was cancelled",
      body: "{{venueName}} cancelled your order. Ask the team there if you need a hand.",
    },
    es: {
      title: "Tu pedido fue cancelado",
      body: "{{venueName}} canceló tu pedido. Pregunta al equipo si necesitas ayuda.",
    },
  },
  followed_brand_event: {
    en: {
      title: "New from {{brandName}}",
      body: "{{eventTitle}}",
    },
    es: {
      title: "Novedad de {{brandName}}",
      body: "{{eventTitle}}",
    },
  },
  stay_request_expired: {
    en: {
      title: "Your stay request ran out",
      body: "Your request for {{venueName}} ran out. You can ask again.",
    },
    es: {
      title: "Tu solicitud de estancia venció",
      body: "Tu solicitud para {{venueName}} venció. Puedes volver a pedirla.",
    },
  },
  stay_check_in_tomorrow: {
    en: {
      title: "Check-in is tomorrow",
      body: "Your stay at {{venueName}} starts {{whenText}}.",
    },
    es: {
      title: "Tu llegada es mañana",
      body: "Tu estancia en {{venueName}} empieza mañana.",
    },
  },
  onboarding_incomplete: {
    en: {
      title: "You're almost there",
      body: "Finish setting up and start finding things to do.",
    },
    es: {
      title: "Ya casi terminas",
      body: "Completa tu perfil y empieza a encontrar planes.",
    },
  },
  re_engagement: {
    en: {
      title: "You're almost there",
      body: "Finish setting up and start discovering experiences.",
    },
    es: {
      title: "Ya casi estás",
      body: "Termina de configurar y empieza a descubrir experiencias.",
    },
  },
  re_engagement_3d: {
    en: {
      title: "New experiences near you",
      body: "Come back and see what's new.",
    },
    es: {
      title: "Nuevas experiencias cerca de ti",
      body: "Vuelve y descubre lo nuevo.",
    },
  },
  re_engagement_7d: {
    en: {
      title: "Miss you on Mingla",
      body: "New experiences are waiting for you.",
    },
    es: {
      title: "Te extrañamos en Mingla",
      body: "Nuevas experiencias te esperan.",
    },
  },
  weekly_digest: {
    en: {
      title: "Your week on Mingla",
      body: "{{digestBody}}",
    },
    es: {
      title: "Tu semana en Mingla",
      body: "{{digestBody}}",
    },
  },
  referral_credited: {
    en: {
      title: "You earned a free month!",
      body: "{{name}} joined Mingla from your invite.",
    },
    es: {
      title: "¡Ganaste un mes gratis!",
      body: "{{name}} se unió a Mingla desde tu invitación.",
    },
  },
};

/** The languages, besides English, that have their own words for this kind. */
export const languagesOf = (type: string): string[] =>
  Object.keys(translations[type] ?? {}).filter((language) => language !== "en").sort();

/** True when this language has words of its own, and is not falling back to English. */
export const hasOwnWords = (type: string, language: string): boolean =>
  language !== "en" && translations[type]?.[language] !== undefined;

/**
 * Returns translated title and body for a push notification.
 *
 * - Falls back to 'en' if the requested language isn't available.
 * - Returns null if the notification type isn't in the translation map
 *   (caller should use the original English strings).
 * - Replaces all {{variable}} placeholders with values from `variables`.
 *   Missing variables are replaced with empty string to avoid broken templates.
 * - Returns null when a name or a title the wording needs is missing, so nobody reads
 *   " wants to connect": the caller's own words are used instead.
 * - Never throws — all errors are caught and logged, returning null.
 */
export function getTranslatedNotification(
  type: string,
  language: string,
  variables: Record<string, string>,
): { title: string; body: string } | null {
  try {
    const typeTranslations = translations[type];
    if (!typeTranslations) {
      return null;
    }

    // Use requested language, fall back to English
    const entry = typeTranslations[language] ?? typeTranslations["en"];
    if (!entry) {
      return null;
    }

    const needed = `${entry.title}${entry.body}`.matchAll(/\{\{(\w+)\}\}/g);
    if ([...needed].some(([, key]) => !variables[key])) return null;

    const interpolate = (template: string): string =>
      template.replace(/\{\{(\w+)\}\}/g, (_match, key) => variables[key] ?? "");

    return {
      title: interpolate(entry.title),
      body: interpolate(entry.body),
    };
  } catch (err) {
    console.warn("[push-translations] Translation failed:", { type, language, err });
    return null;
  }
}
