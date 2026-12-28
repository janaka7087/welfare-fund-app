// ---------------------------------------------------------------------------
// Supabase project: "Welfare Fund" (ap-northeast-1, Tokyo).
// From Project Settings -> API Keys.
//
// This is the *publishable* key. It is designed to be public: it sits in every
// visitor's browser and carries no privileges of its own. Everything it may
// read or write is decided by the row level security policies in db/schema.sql.
// (Supabase is retiring the older `anon` JWT keys in early 2027; publishable
// keys are the replacement and work the same way here.)
//
// NEVER put a secret key (sb_secret_... or service_role) in this file. Those
// bypass row level security entirely, and this file ships to every phone.
// ---------------------------------------------------------------------------
export const SUPABASE_URL = "https://gnqrnxkjhkkjcozhzghx.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_EwHuTewi_L-zQdGp_DxAjA_eWPQKHwY";

// Shown on the public page so members know where to transfer money.
// Leave null to fall back to whatever is stored in the settings table.
export const BANK_DETAILS_FALLBACK = null;

// The newest year offered in the "Credit to year" dropdowns. The oldest comes
// from the fund's own start date, so the list always covers the fund's whole
// life plus room to run. Raise this if the fund outlives it.
export const LATEST_SELECTABLE_YEAR = 2050;

// Members sign in with their name, not an email address. Supabase authenticates
// by email, so the app turns "Dasanayaka" into "dasanayaka@welfarefund.local"
// behind the scenes. Nothing is ever sent to this domain -- it exists only to
// give each member a unique, stable login id.
//
// It must match the domain in db/create_logins.sql. Change both or neither.
export const LOGIN_DOMAIN = "welfarefund.local";
