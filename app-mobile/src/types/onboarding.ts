// ─── State Machine ───

export type OnboardingStep = 1 | 2 | 3 | 4 | 5 | 6 | 7

export type Step1SubStep =
  | 'language'
  | 'welcome'
  | 'phone'
  | 'otp'
  | 'tickets_found'
  | 'gender_identity'
  | 'details'
export type Step2SubStep = 'value_prop' | 'intents'
export type Step3SubStep = 'location'
// ORCH-0434: 'budget', 'manual_location', 'when' removed — GPS mandatory, date defaults to this_weekend
export type Step4SubStep =
  | 'celebration'
  | 'categories'
  | 'transport'
  | 'travel_time'

// CHANGED: Step 5 now only has 'friends_and_pairing'
export type Step5SubStep = 'friends_and_pairing'

// NEW: Step 6
export type Step6SubStep = 'collaborations'

// NEW: Step 7
export type Step7SubStep = 'consent' | 'getting_experiences'

export type SubStep =
  | Step1SubStep
  | Step2SubStep
  | Step3SubStep
  | Step4SubStep
  | Step5SubStep
  | Step6SubStep
  | Step7SubStep

export interface OnboardingNavState {
  step: OnboardingStep
  subStep: SubStep
}

// ─── Collected Data ───

// ORCH-0434: DEFAULT_PRICE_TIERS removed — no price tier selection in onboarding.

export interface AddedFriend {
  type: 'existing' | 'invited'
  userId?: string
  username?: string
  phoneE164: string
  displayName: string
  avatarUrl?: string | null
  friendshipStatus: 'none' | 'pending_sent' | 'pending_received' | 'friends'
}

export interface CreatedSession {
  name: string
  participants: AddedFriend[]
}

// NEW: Pair request data tracked during onboarding
export interface OnboardingPairAction {
  type: 'sent' | 'accepted' | 'queued'
  targetUserId?: string
  targetPhoneE164?: string
  targetDisplayName: string
  tier: 1 | 2 | 3
  requestId?: string
  pairingId?: string
  inviteId?: string
}

export interface OnboardingData {
  // Step 1
  // Step 1 — Name (collected on welcome screen)
  firstName: string
  lastName: string

  // ORCH-1228 (Apple Guideline 4): true when the user authenticated via Sign in
  // with Apple. Apple's Authentication Services already supplies the name (first
  // sign-in only) and may hide the email behind private relay, so we must NOT
  // block these users on a mandatory name/email entry screen. The welcome-step
  // name gate becomes non-blocking when this is true; the Apple-provided name is
  // still pre-filled when available.
  isAppleSignIn: boolean

  phoneNumber: string       // E.164 format
  phoneCountryCode: string  // ISO 3166-1 alpha-2 (e.g., 'US')
  phoneVerified: boolean

  // Step 1 — Identity & Details (after OTP)
  userGender: string | null            // gender identity value from GENDER_OPTIONS
  userBirthday: Date | null            // date of birth
  userCountry: string                  // ISO 3166-1 alpha-2 (defaults to phoneCountryCode)
  userPreferredLanguage: string        // ISO 639-1 (defaults to device locale)

  // Step 2
  selectedIntents: string[]  // intent IDs: 'adventurous', 'first-date', etc.

  // Step 3
  locationGranted: boolean
  coordinates: { lat: number; lng: number } | null
  cityName: string | null
  // #4912 — an ad link's city preset in onboarding: kept with the saved
  // onboarding data so reopening onboarding keeps the skipped location step
  // (latched) and the city's currency and units.
  linkCitySeed?: {
    userId: string
    city: string
    locale: { currency: string; measurement_system: 'metric' | 'imperial' } | null
    latched: boolean
  } | null
  useGpsLocation: boolean

  // Step 4
  manualLocation: string | null  // city name typed by user (when GPS denied)
  /** #4334 — Google place id of the "Choose your city" pick (null otherwise). */
  manualLocationPlaceId?: string | null
  selectedCategories: string[]   // slug IDs: 'nature', 'drinks_and_music', etc.
  dateOption: string             // ORCH-0434: 'today' | 'this_weekend' | 'pick_dates'
  selectedDates: string[]        // ORCH-0434: ISO date strings for pick_dates mode
  travelMode: 'walking' | 'biking' | 'transit' | 'driving'
  travelTimeMinutes: number      // 15, 30, 45, or 60

  // Step 5 — Friends & Pairing
  addedFriends: AddedFriend[]
  pairActions: OnboardingPairAction[]  // tracks pair requests sent/accepted
  skippedFriends: boolean

  // Step 6 — Collaborations
  createdSessions: CreatedSession[]
  collabActionTaken: boolean  // true after first session create or invite accept in Step 6
}

// ─── Country Data ───

export interface CountryData {
  code: string       // ISO 3166-1 alpha-2 (e.g., 'US')
  name: string       // 'United States'
  dialCode: string   // '+1'
  flag: string       // emoji
}

// ─── Gender Options ───

export const GENDER_OPTIONS = [
  'man',
  'woman',
  'non-binary',
  'transgender',
  'genderqueer',
  'genderfluid',
  'agender',
  'prefer-not-to-say',
] as const

export const GENDER_DISPLAY_LABELS: Record<string, string> = {
  'man': 'Man',
  'woman': 'Woman',
  'non-binary': 'Non-binary',
  'transgender': 'Transgender',
  'genderqueer': 'Genderqueer',
  'genderfluid': 'Genderfluid',
  'agender': 'Agender',
  'prefer-not-to-say': 'Prefer not to say',
}

// ─── Intent Options (matches existing codebase) ───

export const ONBOARDING_INTENTS = [
  { id: 'adventurous', label: 'Adventurous', icon: 'compass-outline', description: 'Explore the unexpected', color: '#F59E0B' },
  { id: 'first-date', label: 'First Dates', icon: 'sparkles', description: 'Nail the first impression', color: '#EC4899' },
  { id: 'romantic', label: 'Romantic', icon: 'heart', description: 'Turn up the spark', color: '#EF4444' },
  { id: 'group-fun', label: 'Group Fun', icon: 'people', description: 'The more the merrier', color: '#8B5CF6' },
  { id: 'picnic-dates', label: 'Picnic Dates', icon: 'sandwich', description: 'Sun, snacks, good times', color: '#10B981' },
  { id: 'take-a-stroll', label: 'Take a Stroll', icon: 'walk-outline', description: 'Wander with purpose', color: '#14B8A6' },
] as const

// ─── Budget Presets (deprecated — kept for backward compat, use PRICE_TIERS) ───
// BUDGET_PRESETS and DEFAULT_BUDGET removed — see constants/priceTiers.ts

// ─── Travel Time Presets ───

export const TRAVEL_TIME_PRESETS = [15, 30, 45, 60] as const
export const DEFAULT_TRAVEL_TIME = 30

// ─── Transport Modes ───

export const TRANSPORT_MODES = [
  { value: 'walking' as const, label: 'Walking', icon: 'walk-outline' },
  { value: 'biking' as const, label: 'Biking', icon: 'bicycle-outline' },
  { value: 'transit' as const, label: 'Transit', icon: 'bus-outline' },
  { value: 'driving' as const, label: 'Driving', icon: 'car-outline' },
] as const

export const DEFAULT_TRANSPORT = 'walking'

// ─── Default Categories ───
// Synced with PostgreSQL default in supabase/migrations/20260228000001_update_categories.sql
// If you change this list, update the DB default too (and vice versa).
// ORCH-0434: Updated to new canonical slugs.
export const DEFAULT_CATEGORIES = ['nature', 'drinks_and_music', 'icebreakers']
