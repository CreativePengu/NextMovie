// ============================================================
// NextMovie – Verbindung zur Datenbank (Supabase)
// ============================================================
// Hier trägst du NACH dem Erstellen deines Supabase-Projekts
// zwei Werte ein (Anleitung Schritt 4 in ANLEITUNG.txt):
//
//   SUPABASE_URL      = Project URL, z. B. https://abcdefgh.supabase.co
//   SUPABASE_ANON_KEY = der "anon public" Schlüssel (darf öffentlich
//                       in der Website stehen, die Datenbank schützt
//                       sich über ihre Regeln selbst)
//
// WICHTIG: Hier NIEMALS den "service_role" Schlüssel eintragen!
// Der gehört nur als geheimes Secret zu GitHub (Anleitung Schritt 7).
//
// Solange hier die Platzhalter stehen, sind Accounts noch nicht
// eingerichtet und die Website zeigt nur den Anmelde-Bildschirm
// mit dem Hinweis „Accounts werden eingerichtet". Jeder braucht
// einen eigenen Account, es gibt keinen Gast-Modus.
window.NEXTMOVIE_CONFIG = {
  SUPABASE_URL: "https://byhgqekqwjsdebesosjr.supabase.co/rest/v1/",
  SUPABASE_ANON_KEY: "sb_publishable_a9SOL6Vv9dvnQXhLZ-E08g_Mxy3dGlD",
};
