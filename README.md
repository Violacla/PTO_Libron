# Congés Pharmacie — setup guide

Leave (PTO) tracker for the pharmacy: 2 managers (admins) + employees.
Web page on **GitHub Pages** (free) + database and logins on **Supabase** (free plan).

Total setup: **about 1 hour 20 min**, in 5 parts. Do them in order.

---

## Part A — Supabase database (≈ 15 min)

1. Create an account at <https://supabase.com>. **Turn on 2FA for this account** (Account → Security): whoever controls it controls all the data.
2. **New project** → name `conges` → region **West EU (Paris)** → generate a strong database password and save it in a password manager.
3. Open **SQL Editor → New query**, paste the whole content of `supabase/schema.sql`, click **Run**. Expected: `Success. No rows returned`.
4. **Authentication → Sign In / Providers**: turn **OFF** "Allow new users to sign up". Leave "Email" on.
5. **Authentication → Multi-Factor**: check that **TOTP (App Authenticator)** is enabled.
6. **Project Settings → API Keys**: copy the **Project URL** and the **publishable** key (older projects call it the `anon` key).
   Never use the `secret` / `service_role` key anywhere.

## Part B — Put the site online with GitHub Pages (≈ 15 min)

7. Open `config.js` and paste the 2 values from step 6. Optionally change `PHARMACY_NAME`.
8. On GitHub: **New repository** → name `conges` → **Public** (free Pages requires it) → Create.
   Public is fine: the code contains no secrets, and the database rules do the protecting.
9. **Add file → Upload files**: drag in `index.html`, `app.js`, `config.js`, `style.css`, `README.md` and the `supabase` folder → **Commit**.
10. **Add file → Create new file**, name it exactly `.github/workflows/keepalive.yml`, paste the content of that file → **Commit**.
    (Created separately because computers often hide folders whose name starts with a dot.)
11. **Settings → Pages** → Source: *Deploy from a branch* → Branch `main`, folder `/ (root)` → Save.
    After about 1 minute the URL appears: `https://YOUR-USERNAME.github.io/conges/`
12. Back in Supabase: **Authentication → URL Configuration** → set **Site URL** to that address, and add the same address under **Redirect URLs**.

## Part C — Create your parents' accounts (≈ 15 min)

13. Supabase → **Authentication → Users → Invite user** → mum's email. Repeat for dad.
14. Each of them clicks the link in the email → chooses a password (12+ characters).
15. Supabase → **SQL Editor**, run once per parent (change the email and name):
    ```sql
    update public.profiles set role = 'admin', active = true, full_name = 'Maman'
    where id = (select id from auth.users where email = 'maman@example.fr');
    ```
16. **Do this yourself, on each parent's laptop (5 min each):** log in with their account. A QR code appears. Scan it with **Google Authenticator** or **Microsoft Authenticator**, on your phone or theirs. Type the 6-digit code, tick **"Mon ordinateur personnel"** and validate.
    From then on, that laptop stays logged in and **never asks for a code again**. Any other computer (including the pharmacy PC) will ask for the code, so a stolen or overheard password alone can't approve anything.
    Never tick that box on the pharmacy computer.

## Part D — Configure and add employees (≈ 15 min)

17. As a parent, **Paramètres** tab: choose *jours ouvrables* (30 d/yr) or *jours ouvrés* (25 d/yr). Your accountant or the latest payslip will say which. Set **Début du suivi** = the 1st of the current month.
18. Invite each employee (same as step 13). They choose their password.
19. **Équipe & soldes** tab → **Gérer** → tick **Actif**, set the name, tick their weekly **rest day(s)** → Enregistrer.
    Rest days are never counted as leave. Your parents' own rest days must be set by the *other* parent.
20. Still in **Gérer** → **Ajuster le solde**: enter each person's current balance from their **latest payslip** ("congés payés acquis / restants"), reason "Solde au démarrage".
    Do the same for the parents if they track their own leave (the *other* parent has to enter it).

Bookmark the URL on the pharmacy computer and on your parents' laptops.

## Part E — Email notifications (≈ 20 min)

What it does: a new request → email to the parents (a parent's own request → email to the *other* parent only). Approved / refused → email to the employee.

21. Create a free account at <https://www.brevo.com> (French service, 300 emails/day free; free emails carry a small "Brevo" footer).
22. Brevo → **Senders, Domains & Dedicated IPs → Senders → Add a sender**: use the pharmacy's email address, then click the confirmation link Brevo emails you.
    If that address is Gmail/Hotmail/Orange, emails may land in spam. Brevo's **Domains** page explains how to authenticate your own domain if that happens.
23. Brevo → **SMTP & API → API Keys → Generate a new API key**. Copy it (starts with `xkeysib-`).
24. Supabase → **SQL Editor → New query**: paste `supabase/notifications.sql` → **Run**.
25. New query, fill in your 3 values, **Run**:
    ```sql
    select vault.create_secret('xkeysib-PASTE-YOUR-KEY', 'brevo_api_key');
    select vault.create_secret('pharmacie@example.fr', 'mail_from');   -- the sender from step 22
    select vault.create_secret('https://YOUR-USERNAME.github.io/conges/', 'app_url');
    ```
    The key is stored encrypted, and nobody using the app can read it.
26. Test: log in as an employee, make a request. The parents should get an email within a minute. The first time, check the spam folder and mark it "not spam".

If nothing arrives, run this in the SQL Editor and read the error:
```sql
select status_code, content from net._http_response order by created desc limit 5;
```

Optional, recommended: also use Brevo for the invite and password-reset emails (Supabase's built-in sender is slow and limited). Supabase → **Authentication → Emails → SMTP Settings** → host `smtp-relay.brevo.com`, port `587`, login + password from Brevo **SMTP & API → SMTP**.

Done.

---

## How it works

| Who | Can do |
|---|---|
| Employee | See own balance, request leave by full or half day (date + time stamped by the server), cancel a pending request, see the team calendar, pick their calendar color (once a year) |
| Parent (admin, with phone code) | Approve / refuse in the order requests were made, see everyone's balances, adjust balances, cancel approved leave, export CSV, see the audit log |
| Nobody | Approve their own leave, adjust their own balance, delete anything, change the request date |

Balance = days earned per full month since the tracking start + adjustments − approved leave − pending requests.
Sundays, French public holidays and each person's rest days are never counted. Saturdays count only in *jours ouvrables* mode, and only as a half-day (0.5, morning): the pharmacy setting "Le samedi est une demi-journée" is on by default (Paramètres tab). Half-days count 0.5.

**Calendar tab:** month view, each person in their own color. Pending requests show dashed with a "?" (managers see everyone's, employees only their own). Each person picks a color from a palette (no two people can share one) and can change it once per 365 days.

## Security summary

- All rules are enforced **inside the database**, so a tech-savvy employee can't bypass them by editing the page. Tested with 20 scenarios (employee tries to self-approve, forge dates, see others…), see `supabase/tests/`.
- Manager powers require password **+ phone code**. On the 2 "trusted" laptops the code is typed once at setup, then never again. Each laptop must have a Windows/Mac login password.
- The person who set it up (you) owns the GitHub and Supabase accounts, with 2FA on both. Your parents never need those accounts.
- New accounts start **inactive** until a parent activates them.
- Every change goes into an audit log that can't be erased (**Journal** tab).
- Sessions end when the browser closes, and after **10 minutes of inactivity** (for the shared pharmacy computer).
- No free-text reason field: nobody is asked to justify their leave.
- Turn on **2FA on the GitHub and Supabase accounts** themselves. They are the master keys.

## Maintenance

- **Monthly (2 min):** Historique → *Exporter*. Keep the CSV file: the free plan has no automatic backups.
- **If the site says it can't connect:** the free database may have paused after a long closure. Supabase → your project → **Resume project**. Data is kept. The keep-alive job (step 10) prevents this. GitHub switches that job off if the repository has no activity for 60 days and sends an email when it does. Click "Enable workflow" when that happens.
- **Forgotten password:** "Mot de passe oublié ?" on the login page.
- **Lost phone (parent):** Supabase → Authentication → Users → that user → delete their MFA factor. They will scan a new QR code at next login.
- **Employee leaves:** Équipe → Gérer → untick Actif. History is kept.
- **Let someone change their color early (only you, from Supabase → SQL Editor):**
  ```sql
  update public.profiles set color_changed_at = null where full_name = 'Alice';
  ```

## Known limits (v1)

- No automatic carry-over or expiry of last year's days: use an adjustment.
- Alsace-Moselle extra holidays are not included.
- Days are earned at the end of each full month.
