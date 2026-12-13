// ============================================================
//  Fill these 2 values from Supabase > Project Settings > API
//  (the "Project URL" and the "publishable" / "anon" key).
//  The publishable key is MEANT to be public: security comes
//  from the database rules, not from hiding this key.
//  NEVER put the "secret" / "service_role" key here.
// ============================================================

export const SUPABASE_URL = 'https://mfddbqwknxtwjilrrpkr.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_bpy5MfuY1oBT7SoouQVYEA_oyUc5Ur6';

// Shared employee mailbox. Employees log in with an identifiant such as
// "op_alice", which becomes  pharmacie.libron+op_alice@gmail.com  behind the scenes
// (Gmail and Outlook deliver "+anything" addresses to the main mailbox).
// Managers keep logging in with their own full email address.
export const SHARED_EMAIL = 'pharmacieclaron@gmail.com';

export const PHARMACY_NAME = 'Pharmacie du Libron';
export const IDLE_MINUTES = 10; // automatic logout after inactivity
