-- Knowledge base demo content for Atlas Group: categories, 16 English articles (one staff-only runbook, one draft),
-- French versions of the six most read,
-- one edit history, a few views, votes and deflections. Idempotent: fixed ids, on conflict do nothing.

insert into public.kb_categories (id, org_id, name, description, position) values
  ('6b000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'Accounts & access', 'Passwords, sign-in, MFA, new starters and access to applications.', 10),
  ('6b000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', 'Email & Microsoft 365', 'Outlook, mailboxes, Teams and SharePoint.', 20),
  ('6b000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', 'Network & VPN', 'Working from home, Wi-Fi in the offices, shared drives.', 30),
  ('6b000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', 'Finance apps', 'Sage payroll and accounting, SAP purchasing.', 40),
  ('6b000000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001', 'Internal ERP', 'Reports, exports and everyday ERP questions.', 50),
  ('6b000000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001', 'Devices & printers', 'Laptops, printers and peripherals.', 60)
on conflict do nothing;

insert into public.kb_articles (id, org_id, category_id, title, summary, tags, status, audience, author_id, created_at, updated_at, published_at, body) values
('6b100000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000001',
 'Reset your password or unlock your account',
 'Self-service reset in two minutes, what to do when you are locked out, and how long a reset takes to reach every app.',
 '{password,locked,sign-in,account}', 'published', 'everyone', '10000000-0000-4000-a000-000000000002',
 now() - interval '40 days', now() - interval '6 days', now() - interval '40 days', $md$
Your Atlas password is the same for Windows, Outlook, Teams, SharePoint and the VPN. Sage and SAP have their own passwords (see the related articles).

## Reset it yourself

1. Go to **Account portal → Reset my password** from any browser, including your phone.
2. Enter your work email and approve the MFA prompt on your phone.
3. Choose a new password: at least 14 characters. A short sentence works well, for example `Three blue boats at noon`.
4. On a company laptop, lock the screen (`Win` + `L`) and sign back in with the new password while connected to the office network or the VPN.

## If you are locked out

After 5 wrong attempts the account locks for **15 minutes** and then unlocks by itself. Waiting is usually faster than a ticket.

If it is still locked after 15 minutes, or you no longer have your MFA phone, create a request with the category *Login problem*. Support will check your identity by phone before unlocking.

## After a reset

| Where | What to do |
|---|---|
| Outlook on your phone | Enter the new password when prompted |
| Teams | Sign out and back in if messages stop arriving |
| Wi-Fi on your laptop | Forget **Atlas-Corp** and reconnect |
| Saved passwords in browsers | Update them, or you will lock yourself out again |

> A password change can take up to **10 minutes** to reach every service.
$md$),

('6b100000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000001',
 'Move multi-factor authentication to a new phone',
 'Register the Authenticator app on your new phone before you reset the old one, or ask support for a temporary pass.',
 '{mfa,authenticator,phone,2fa}', 'published', 'everyone', '10000000-0000-4000-a000-000000000002',
 now() - interval '35 days', now() - interval '35 days', now() - interval '35 days', $md$
Do this **before** you wipe or hand back your old phone.

## With both phones in hand

1. Install **Microsoft Authenticator** on the new phone.
2. On your laptop, open **Account portal → Security info**.
3. Choose **Add sign-in method → Authenticator app** and scan the QR code with the new phone.
4. Approve the test notification.
5. Set the new phone as the **default sign-in method**, then delete the old phone from the list.

## Old phone lost, broken or already reset

You cannot approve sign-ins any more. Create a request with the category *Login problem* and mention *MFA*. Support will call you on your desk or mobile number, confirm your identity and issue a **temporary access pass** valid for 8 hours so you can register the new phone yourself.

## Tips

- Turn on cloud backup in Authenticator so the next move is automatic.
- Never approve a prompt you did not start. Report it: it means someone has your password.
$md$),

('6b100000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000001',
 'Request access to an application, shared drive or SharePoint site',
 'What to put in the request so it is approved first time, who approves it, and how long it takes.',
 '{access,permissions,sap,sharepoint,shared drive,onboarding}', 'published', 'everyone', '10000000-0000-4000-a000-000000000003',
 now() - interval '30 days', now() - interval '3 days', now() - interval '30 days', $md$
Access is granted on your manager's approval. Requests with the right details are usually done the **same day**.

## What to include

- **The system**: SAP, Sage, Internal ERP, a SharePoint site or a shared drive folder.
- **The level**: read only, or edit. For SAP, name the module (purchasing, inventory, finance).
- **A colleague with the same access**, if you know one. It is the fastest way to get the right profile.
- **Until when**, for temporary access (an audit, a replacement during leave).

## How it works

1. Create a request with the category *Access request*.
2. Your manager receives an approval notification.
3. Once approved, support grants the access and replies on the request.
4. Sign out and back in to the application for the new rights to apply.

## SharePoint and Teams

If you already know the site owner, ask them directly from the site: **Request access** on the error page sends them an email and is often quicker than a ticket.

> Finance and HR folders always need approval from the folder owner as well as your manager.
$md$),

('6b100000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000001',
 'New starter: your first-day IT checklist',
 'Everything to set up on day one: laptop sign-in, MFA, Outlook, Teams, printers and the applications for your role.',
 '{onboarding,new starter,laptop,first day}', 'published', 'everyone', '10000000-0000-4000-a000-000000000005',
 now() - interval '28 days', now() - interval '28 days', now() - interval '28 days', $md$
Welcome to Atlas. This takes about **30 minutes**; do it in this order.

1. **Sign in to your laptop** with the email and temporary password from your welcome letter. You will be asked to choose your own password.
2. **Set up MFA**: install Microsoft Authenticator on your phone and follow the prompts at first sign-in.
3. **Open Outlook and Teams**. They configure themselves. Pin them to the taskbar.
4. **Connect to Wi-Fi** *Atlas-Corp* with your email and password (not *Atlas-Guest*).
5. **Add a printer**: see *Add a network printer* in this knowledge base.
6. **Install the VPN** from *Company Portal* if you will work from home.

## Applications for your role

Your manager requested the usual access before you arrived. If something is missing, see *Request access to an application*.

| Team | Usually has |
|---|---|
| Finance | Sage, SAP finance, Finance SharePoint |
| Purchasing | SAP purchasing, Internal ERP |
| Sales and operations | Internal ERP, shared reports |

## Need a hand?

Create a request from **New request**, or visit the IT desk on the 2nd floor between 9:00 and 11:00 during your first week.
$md$),

('6b100000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000002',
 'Outlook keeps asking for your password',
 'Usually a stale saved credential after a password change. Clear it, restart Outlook, and sign in once.',
 '{outlook,password,prompt,email,microsoft 365}', 'published', 'everyone', '10000000-0000-4000-a000-000000000002',
 now() - interval '38 days', now() - interval '12 days', now() - interval '38 days', $md$
The prompt almost always appears after a password change, when Windows still holds the old one.

## Fix it in 3 minutes

1. Close Outlook completely (check the system tray too).
2. Open **Start → Credential Manager → Windows Credentials**.
3. Remove every entry containing `MicrosoftOffice`, `outlook` or `ADAL`.
4. Restart Outlook and sign in **once** with your current password and MFA.

## Still prompting?

- **Check the date and time** on your laptop are set automatically: a clock that is more than 5 minutes off breaks sign-in.
- **On the VPN at home?** Disconnect, open Outlook, then reconnect.
- **Outlook on your phone**: remove the account in the Outlook app and add it again.

If the prompt comes back within a day, create a request with the category *Mailbox issue* and mention when it started and whether webmail works.
$md$),

('6b100000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000002',
 'Your mailbox is full: free up space quickly',
 'Find the largest emails, empty Deleted Items, and turn on the online archive so it does not happen again.',
 '{mailbox,full,quota,outlook,archive}', 'published', 'everyone', '10000000-0000-4000-a000-000000000002',
 now() - interval '33 days', now() - interval '33 days', now() - interval '33 days', $md$
Mailboxes hold **50 GB**. When full, you can still read email but can no longer send or receive.

## Free space now

1. In Outlook, click **File → Tools → Mailbox Cleanup**, then **View Mailbox Size** to see which folders are big.
2. Search with `size:>10MB` and delete or save attachments you no longer need to OneDrive.
3. Empty **Deleted Items** *and* **Recoverable Items** (right-click Deleted Items → *Recover deleted items* → select all → *Purge*).
4. Check **Sent Items**: it is often the largest folder.

Sending and receiving resume within about 15 minutes.

## Stop it happening again

Your **Online Archive** gives you another 100 GB. Create a request with the category *Mailbox issue* asking to enable it; emails older than two years then move there automatically and stay searchable.

> Shared mailboxes have their own quota. Ask the mailbox owner to clean them up.
$md$),

('6b100000-0000-4000-a000-000000000007', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000003',
 'Connect to the VPN from home',
 'Install the client from Company Portal, sign in with MFA, and know which apps need the VPN.',
 '{vpn,remote,home,install,globalprotect}', 'published', 'everyone', '10000000-0000-4000-a000-000000000004',
 now() - interval '41 days', now() - interval '20 days', now() - interval '41 days', $md$
The VPN is needed for **Sage, SAP, Internal ERP and the shared drives**. Outlook, Teams and SharePoint work without it.

## First time

1. Open **Company Portal** and install **Atlas VPN**. It needs a restart.
2. Click the VPN icon in the system tray and enter the portal address `vpn.atlas.test`.
3. Sign in with your work email, password and MFA.

## Every day

Click the tray icon → **Connect**. The icon turns solid when connected.

## It will not install

- You need about 500 MB free and the laptop must be up to date: run **Settings → Windows Update** first.
- New laptops can take **2 hours** after first sign-in before Company Portal shows the VPN.

## It will not connect

| Message | What to do |
|---|---|
| *Gateway unreachable* | Check your home internet works; restart your router |
| *Authentication failed* | Your password may have changed: sign in to Windows first |
| *Certificate error* | Connect to the office network once, or create a request |
$md$),

('6b100000-0000-4000-a000-000000000008', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000003',
 'VPN disconnects every hour or keeps dropping',
 'Hourly drops are a power-saving or Wi-Fi roaming issue. Three settings fix most cases.',
 '{vpn,disconnect,drops,wifi,remote}', 'published', 'everyone', '10000000-0000-4000-a000-000000000004',
 now() - interval '26 days', now() - interval '9 days', now() - interval '26 days', $md$
The VPN session itself lasts 12 hours. Drops every hour, or every few minutes, come from the laptop or the home network.

## Try these, in order

1. **Plug in the charger.** On battery, Windows may switch the Wi-Fi card to power saving.
2. **Turn off Wi-Fi power saving**: *Device Manager → Network adapters → your Wi-Fi card → Properties → Power Management*, untick *Allow the computer to turn off this device*.
3. **Use the 5 GHz network** of your router if it has two, or a cable if you can.
4. **Update the VPN client** from Company Portal.

## Still dropping?

Create a request with the category *VPN connection* and include:

- roughly when the drops happen (every hour on the hour? at random?);
- whether it happens on another network, for example your phone's hotspot;
- a screenshot of the VPN client's **Troubleshooting → Logs** page.

If the hotspot works fine, the problem is the home router, and restarting it or updating its firmware usually fixes it.
$md$),

('6b100000-0000-4000-a000-000000000009', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000003',
 'Wi-Fi in the offices and meeting rooms',
 'Which network to use, why Atlas-Guest cannot reach internal apps, and what to do when the meeting room Wi-Fi drops.',
 '{wifi,wireless,meeting room,guest,network}', 'published', 'everyone', '10000000-0000-4000-a000-000000000004',
 now() - interval '22 days', now() - interval '22 days', now() - interval '22 days', $md$
## Which network

| Network | For | Reaches internal apps |
|---|---|---|
| **Atlas-Corp** | Company laptops and phones | Yes |
| **Atlas-Guest** | Visitors and personal devices | No, internet only |

Company laptops join **Atlas-Corp** automatically. Sign in with your work email and password if asked.

## Guest access for visitors

Reception prints a guest code valid for one day. Guests must not use Atlas-Corp.

## Wi-Fi drops in a meeting room

Meeting rooms B and C are the busiest. When 15 or more people join a video call, connections can drop.

1. Move closer to the door: the access points are in the corridor.
2. Turn off video for people not presenting.
3. Use the **wired port** on the table for the presenter's laptop.

If drops happen in an almost empty room, create a request with the category *Slow network* and name the room and the time, so the network team can check the access point logs.
$md$),

('6b100000-0000-4000-a000-000000000010', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000004',
 'Sage: cannot log in or "licence already in use"',
 'Sage passwords are separate from Windows. Here is how to reset them and free a licence left open on another session.',
 '{sage,login,licence,password,accounting}', 'published', 'everyone', '10000000-0000-4000-a000-000000000003',
 now() - interval '37 days', now() - interval '15 days', now() - interval '37 days', $md$
Sage uses **its own password**, not your Windows one, and it expires every 90 days.

## Wrong password or expired

1. On the Sage sign-in screen, click **Forgot password**. The reset email arrives within 5 minutes.
2. If no email arrives, check that you are on the VPN when working from home, then create a request with the category *Login problem* and choose **Sage**.

## "Licence already in use"

Sage allows one session per user. The message means your previous session did not close, often after the laptop went to sleep or the VPN dropped.

1. Wait **20 minutes**: idle sessions are closed automatically.
2. If you cannot wait (payroll deadline), create a request with priority **High**: support can close the session immediately.

## Sage is slow or freezes when opening a company file

- Make sure nobody is running a **month-end close** on the same company file; it locks some screens for up to 30 minutes.
- From home, the VPN must be connected *before* you open Sage.
$md$),

('6b100000-0000-4000-a000-000000000011', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000004',
 'Sage payroll run stops with an error',
 'What the common payroll errors mean, what you can safely retry, and what to send support so a stuck run is fixed fast.',
 '{sage,payroll,error,month end,calculation}', 'published', 'everyone', '10000000-0000-4000-a000-000000000003',
 now() - interval '36 days', now() - interval '4 days', now() - interval '36 days', $md$
**Never delete or reset a payroll period** to get past an error: it cannot be undone.

## Safe to retry

1. Close every other Sage window on your laptop.
2. Run **Tools → Check data** on the company file. Fix the employees it lists (usually a missing bank detail or tax code).
3. Start the run again.

## Common errors

| Code | Meaning | What to do |
|---|---|---|
| `SG-4012` | An employee record is incomplete | Run *Check data*; complete the record it names |
| `SG-5001` | The period is locked by another user | Ask colleagues to close Sage, wait 10 minutes |
| `SG-7300` | Rounding differences above tolerance | Do not retry: create a request |

## Totals off by a few cents

Small differences usually come from rounding on part-time hours. Export the payslip summary and compare with last month before closing the period.

## Create a request if it still fails

Choose priority **Critical** if pay day is within 2 working days. Include the error code, the period, the number of employees affected and a screenshot. Sarah's ERP team handles payroll first thing in the morning on closing days.
$md$),

('6b100000-0000-4000-a000-000000000012', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000004',
 'SAP supplier import: fix rejected lines',
 'Most rejected lines are a file format problem: UTF-8 encoding, separators, dates and duplicate supplier numbers.',
 '{sap,import,csv,supplier,utf-8,accents}', 'published', 'everyone', '10000000-0000-4000-a000-000000000003',
 now() - interval '31 days', now() - interval '31 days', now() - interval '31 days', $md$
SAP shows the first rejected line number. Fixing the file and importing again is safe: lines already imported are skipped.

## Check the file

1. **Encoding UTF-8.** Accented names (é, ç, ü) are rejected otherwise. In Excel: *Save As → CSV UTF-8 (comma delimited)*.
2. **Separator**: semicolon `;`, not comma.
3. **Dates** as `YYYY-MM-DD`.
4. **Amounts** with a dot for decimals and no thousands separator: `1250.50`.
5. **No empty lines** at the end of the file.

## Common messages

| Message | Cause |
|---|---|
| *Supplier already exists* | The supplier number is in SAP already: remove the line or update the supplier instead |
| *Invalid character in field NAME1* | The file is not UTF-8 |
| *Mandatory field missing* | VAT number or country code is empty |

## Still rejected?

Create a request with the category *Data import*, attach the file and the screenshot of the error. Do not send bank details by email.
$md$),

('6b100000-0000-4000-a000-000000000013', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000005',
 'ERP reports: Excel export crashes or shows duplicate rows',
 'Export large reports as CSV, refresh before exporting, and check the date filter when rows appear twice.',
 '{erp,excel,export,report,duplicate}', 'published', 'everyone', '10000000-0000-4000-a000-000000000005',
 now() - interval '27 days', now() - interval '27 days', now() - interval '27 days', $md$
## Export crashes or never finishes

The Excel export is limited to about **100,000 rows**.

1. Narrow the report: one month, one entity or one site at a time.
2. Or choose **Export → CSV**, which has no limit and opens in Excel.
3. Close other Excel files first; a large export needs memory.

## Duplicate rows in the monthly sales report

Rows usually appear twice when:

- the **date filter** includes the last day of the month twice (from *1st to 1st* instead of *1st to 31st*);
- an order was **amended** after invoicing: the report shows both versions. Tick *Latest version only*.

Click **Refresh data** before exporting: reports are cached for 1 hour.

## Still wrong?

Create a request with the category *Report bug* and include the report name, the filters you used and two example order numbers that appear twice.
$md$),

('6b100000-0000-4000-a000-000000000014', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000006',
 'Add a network printer or fix a stuck print job',
 'Add the printer nearest to you in one click, clear a stuck queue, and release secure print jobs with your badge.',
 '{printer,print,queue,badge,devices}', 'published', 'everyone', '10000000-0000-4000-a000-000000000002',
 now() - interval '24 days', now() - interval '24 days', now() - interval '24 days', $md$
## Add a printer

1. Open **Company Portal → Printers**.
2. Pick the printer by floor, for example `ATL-2F-EAST`, and click **Install**.
3. Print a test page.

Printers are only visible on the office network or the VPN.

## Secure print

Jobs sent to **Atlas-SecurePrint** wait for you. Tap your badge on any printer and choose the job. Jobs are kept for **24 hours**.

## A job is stuck

1. Open **Settings → Bluetooth & devices → Printers & scanners**, choose the printer, then **Open print queue**.
2. Cancel every job in the queue.
3. Restart the laptop and print again.

## The printer itself shows an error

Paper jams and empty toner: follow the instructions on the printer screen. Spare toner is in the stationery cupboard on each floor. For anything else, create a request and name the printer (the label on its front).
$md$),

('6b100000-0000-4000-a000-000000000015', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000001',
 'Runbook: unlock an account and revoke sessions after a suspicious sign-in',
 'Support staff only. Identity check, unlock, session revocation and follow-up for a compromised or repeatedly locked account.',
 '{runbook,security,entra,lockout,staff}', 'published', 'staff', '10000000-0000-4000-a000-000000000005',
 now() - interval '18 days', now() - interval '18 days', now() - interval '18 days', $md$
Use this when an account locks repeatedly, or a user reports an MFA prompt they did not start.

## 1. Verify the caller

Call back on the number in the HR directory, never the number the caller gives. Ask for their manager's name and their employee number.

## 2. Contain

1. In the identity admin centre, open the user and choose **Revoke sessions**.
2. Reset the password with *Require change at next sign-in*.
3. Check **Sign-in logs** for the last 7 days: note unfamiliar countries or IP addresses.
4. If MFA methods were added recently and the user did not add them, delete them.

## 3. Unlock and hand back

Unlock the account and stay on the phone while the user signs in and re-registers MFA.

## 4. Follow up

- Sign-ins from unknown locations: escalate to Leila and open a security incident.
- Repeated lockouts with no suspicious sign-in: usually an old password saved on a phone or a mapped drive. Ask the user to check their devices.
- Record what you did in an **internal note** on the ticket.
$md$),

('6b100000-0000-4000-a000-000000000016', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000004',
 'Sage: VAT calculated wrongly on credit notes',
 'Draft: how credit notes pick their VAT code and how to correct one that used the wrong rate.',
 '{sage,vat,credit note,tax}', 'draft', 'everyone', '10000000-0000-4000-a000-000000000003',
 now() - interval '2 days', now() - interval '2 days', null, $md$
Credit notes take the VAT code of the **original invoice line**, not the current default for the product.

## Check the code

1. Open the credit note and look at the *Tax code* column.
2. Compare it with the original invoice.

## Correct it

*To be completed with the steps validated by finance.*
$md$)
on conflict do nothing;

-- French versions of the six most read articles: same translation group as the English original
insert into public.kb_articles (id, org_id, category_id, title, summary, tags, status, audience, author_id, lang, group_id, created_at, updated_at, published_at, body) values
('6b100000-0000-4000-a000-000000000021', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000001',
 'Mot de passe oublié : réinitialiser votre mot de passe ou débloquer votre compte',
 'Réinitialisation en libre-service en deux minutes, que faire si le compte est bloqué, et combien de temps prend la propagation.',
 '{mot de passe,oublié,bloqué,connexion,compte}', 'published', 'everyone', '10000000-0000-4000-a000-000000000002', 'fr', '6b100000-0000-4000-a000-000000000001',
 now() - interval '39 days', now() - interval '6 days', now() - interval '39 days', $md$
Votre mot de passe Atlas est le même pour Windows, Outlook, Teams, SharePoint et le VPN. Sage et SAP ont leur propre mot de passe.

## Le réinitialiser vous-même

1. Ouvrez **Portail du compte → Réinitialiser mon mot de passe** depuis n'importe quel navigateur, y compris sur votre téléphone.
2. Saisissez votre e-mail professionnel et validez la notification MFA sur votre téléphone.
3. Choisissez un nouveau mot de passe d'au moins 14 caractères. Une courte phrase fonctionne bien, par exemple `Trois bateaux bleus à midi`.
4. Sur un ordinateur de l'entreprise, verrouillez l'écran (`Win` + `L`) puis reconnectez-vous avec le nouveau mot de passe, sur le réseau du bureau ou via le VPN.

## Si votre compte est bloqué

Après 5 tentatives erronées, le compte est bloqué **15 minutes** puis se débloque tout seul. Attendre est souvent plus rapide qu'une demande.

S'il est toujours bloqué après 15 minutes, ou si vous n'avez plus votre téléphone MFA, créez une demande de type *Problème de connexion*. Le support vérifiera votre identité par téléphone avant de débloquer le compte.

## Après une réinitialisation

| Où | Que faire |
|---|---|
| Outlook sur le téléphone | Saisir le nouveau mot de passe à la demande |
| Teams | Se déconnecter puis se reconnecter si les messages n'arrivent plus |
| Wi-Fi de l'ordinateur | Oublier **Atlas-Corp** et se reconnecter |
| Mots de passe enregistrés dans le navigateur | Les mettre à jour, sinon le compte se bloquera de nouveau |

> Un changement de mot de passe peut prendre jusqu'à **10 minutes** pour atteindre tous les services.
$md$),

('6b100000-0000-4000-a000-000000000023', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000001',
 'Demander l''accès à une application, un dossier partagé ou un site SharePoint',
 'Ce qu''il faut indiquer pour que la demande soit validée du premier coup, qui l''approuve et combien de temps cela prend.',
 '{accès,droits,sap,sharepoint,dossier partagé,arrivée}', 'published', 'everyone', '10000000-0000-4000-a000-000000000003', 'fr', '6b100000-0000-4000-a000-000000000003',
 now() - interval '29 days', now() - interval '3 days', now() - interval '29 days', $md$
Les accès sont accordés après validation de votre responsable. Une demande complète est généralement traitée **le jour même**.

## À indiquer

- **Le système** : SAP, Sage, ERP interne, un site SharePoint ou un dossier du lecteur partagé.
- **Le niveau** : lecture seule ou modification. Pour SAP, précisez le module (achats, stocks, finance).
- **Un collègue qui a le même accès**, si vous en connaissez un. C'est le moyen le plus rapide d'obtenir le bon profil.
- **Jusqu'à quand**, pour un accès temporaire (audit, remplacement pendant un congé).

## Comment ça se passe

1. Créez une demande de type *Demande d'accès*.
2. Votre responsable reçoit une notification d'approbation.
3. Une fois validée, le support accorde l'accès et répond sur la demande.
4. Déconnectez-vous puis reconnectez-vous à l'application pour que les nouveaux droits s'appliquent.

> Les dossiers Finance et RH nécessitent aussi l'accord du propriétaire du dossier.
$md$),

('6b100000-0000-4000-a000-000000000025', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000002',
 'Outlook demande sans arrêt votre mot de passe',
 'En général, un ancien identifiant enregistré après un changement de mot de passe. Supprimez-le, redémarrez Outlook et connectez-vous une fois.',
 '{outlook,mot de passe,identifiants,e-mail,microsoft 365}', 'published', 'everyone', '10000000-0000-4000-a000-000000000002', 'fr', '6b100000-0000-4000-a000-000000000005',
 now() - interval '37 days', now() - interval '12 days', now() - interval '37 days', $md$
La fenêtre apparaît presque toujours après un changement de mot de passe, quand Windows conserve encore l'ancien.

## Corriger en 3 minutes

1. Fermez complètement Outlook (vérifiez aussi la zone de notification).
2. Ouvrez **Démarrer → Gestionnaire d'identification → Informations d'identification Windows**.
3. Supprimez chaque entrée contenant `MicrosoftOffice`, `outlook` ou `ADAL`.
4. Redémarrez Outlook et connectez-vous **une fois** avec votre mot de passe actuel et la MFA.

## Toujours la même fenêtre ?

- **Vérifiez la date et l'heure** de l'ordinateur : une horloge décalée de plus de 5 minutes empêche la connexion.
- **Sur le VPN à la maison ?** Déconnectez-le, ouvrez Outlook, puis reconnectez le VPN.
- **Outlook sur le téléphone** : supprimez le compte dans l'application et ajoutez-le à nouveau.
$md$),

('6b100000-0000-4000-a000-000000000027', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000003',
 'Se connecter au VPN depuis chez soi',
 'Installer le client depuis Company Portal, se connecter avec la MFA, et savoir quelles applications ont besoin du VPN.',
 '{vpn,télétravail,maison,installation}', 'published', 'everyone', '10000000-0000-4000-a000-000000000004', 'fr', '6b100000-0000-4000-a000-000000000007',
 now() - interval '40 days', now() - interval '20 days', now() - interval '40 days', $md$
Le VPN est nécessaire pour **Sage, SAP, l'ERP interne et les lecteurs partagés**. Outlook, Teams et SharePoint fonctionnent sans.

## La première fois

1. Ouvrez **Company Portal** et installez **Atlas VPN**. Un redémarrage est nécessaire.
2. Cliquez sur l'icône VPN dans la zone de notification et saisissez l'adresse du portail `vpn.atlas.test`.
3. Connectez-vous avec votre e-mail professionnel, votre mot de passe et la MFA.

## Chaque jour

Icône dans la zone de notification → **Se connecter**. L'icône devient pleine une fois connecté.

## La connexion échoue

| Message | Que faire |
|---|---|
| *Passerelle injoignable* | Vérifiez votre connexion internet ; redémarrez la box |
| *Échec de l'authentification* | Votre mot de passe a peut-être changé : connectez-vous d'abord à Windows |
| *Erreur de certificat* | Connectez-vous une fois au réseau du bureau, ou créez une demande |
$md$),

('6b100000-0000-4000-a000-000000000028', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000003',
 'Le VPN se déconnecte toutes les heures ou coupe souvent',
 'Des coupures régulières viennent de l''économie d''énergie ou du Wi-Fi. Trois réglages règlent la plupart des cas.',
 '{vpn,déconnexion,coupure,wifi,télétravail}', 'published', 'everyone', '10000000-0000-4000-a000-000000000004', 'fr', '6b100000-0000-4000-a000-000000000008',
 now() - interval '25 days', now() - interval '9 days', now() - interval '25 days', $md$
La session VPN dure 12 heures. Des coupures toutes les heures, ou toutes les quelques minutes, viennent de l'ordinateur ou du réseau de la maison.

## À essayer, dans l'ordre

1. **Branchez le chargeur.** Sur batterie, Windows peut mettre la carte Wi-Fi en économie d'énergie.
2. **Désactivez l'économie d'énergie du Wi-Fi** : *Gestionnaire de périphériques → Cartes réseau → votre carte Wi-Fi → Propriétés → Gestion de l'alimentation*, décochez *Autoriser l'ordinateur à éteindre ce périphérique*.
3. **Utilisez le réseau 5 GHz** de votre box s'il existe, ou un câble si possible.
4. **Mettez à jour le client VPN** depuis Company Portal.

## Les coupures continuent ?

Testez avec le partage de connexion de votre téléphone. Si tout fonctionne, le problème vient de la box : la redémarrer ou mettre à jour son logiciel règle généralement le souci. Sinon, notez quand les coupures se produisent et joignez une capture de la page **Dépannage → Journaux** du client VPN.
$md$),

('6b100000-0000-4000-a000-000000000030', '00000000-0000-4000-a000-000000000001', '6b000000-0000-4000-a000-000000000004',
 'Sage : connexion impossible ou « licence déjà utilisée »',
 'Le mot de passe Sage est distinct de celui de Windows. Comment le réinitialiser et libérer une licence restée ouverte.',
 '{sage,connexion,licence,mot de passe,comptabilité}', 'published', 'everyone', '10000000-0000-4000-a000-000000000003', 'fr', '6b100000-0000-4000-a000-000000000010',
 now() - interval '36 days', now() - interval '15 days', now() - interval '36 days', $md$
Sage utilise **son propre mot de passe**, pas celui de Windows, et il expire tous les 90 jours.

## Mot de passe erroné ou expiré

1. Sur l'écran de connexion Sage, cliquez sur **Mot de passe oublié**. L'e-mail arrive en moins de 5 minutes.
2. Si rien n'arrive, vérifiez que vous êtes connecté au VPN en télétravail.

## « Licence déjà utilisée »

Sage autorise une session par utilisateur. Le message signifie que votre session précédente ne s'est pas fermée, souvent après une mise en veille ou une coupure du VPN.

1. Attendez **20 minutes** : les sessions inactives sont fermées automatiquement.
2. Si vous ne pouvez pas attendre (échéance de paie), créez une demande en priorité **Haute** : le support peut fermer la session immédiatement.
$md$)
on conflict do nothing;

-- one edit of a published article, so the history screen has something to show
update public.kb_articles set body = replace(body, 'about **30 minutes**', 'about **30 minutes** (an hour if your laptop is brand new)'),
  updated_by = '10000000-0000-4000-a000-000000000002'
where id = '6b100000-0000-4000-a000-000000000004'
  and not exists (select 1 from public.kb_article_versions where article_id = '6b100000-0000-4000-a000-000000000004');

update public.kb_articles a set view_count = v.n from (values
  ('6b100000-0000-4000-a000-000000000001'::uuid, 412), ('6b100000-0000-4000-a000-000000000005'::uuid, 296),
  ('6b100000-0000-4000-a000-000000000007'::uuid, 251), ('6b100000-0000-4000-a000-000000000008'::uuid, 188),
  ('6b100000-0000-4000-a000-000000000010'::uuid, 164), ('6b100000-0000-4000-a000-000000000003'::uuid, 141),
  ('6b100000-0000-4000-a000-000000000011'::uuid, 97), ('6b100000-0000-4000-a000-000000000006'::uuid, 83),
  ('6b100000-0000-4000-a000-000000000012'::uuid, 71), ('6b100000-0000-4000-a000-000000000014'::uuid, 66),
  ('6b100000-0000-4000-a000-000000000002'::uuid, 58), ('6b100000-0000-4000-a000-000000000013'::uuid, 52),
  ('6b100000-0000-4000-a000-000000000004'::uuid, 47), ('6b100000-0000-4000-a000-000000000009'::uuid, 39),
  ('6b100000-0000-4000-a000-000000000015'::uuid, 12)) v(id, n)
where a.id = v.id and a.view_count = 0;

insert into public.kb_votes (article_id, user_id, org_id, helpful) values
  ('6b100000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', true),
  ('6b100000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001', true),
  ('6b100000-0000-4000-a000-000000000005', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', true),
  ('6b100000-0000-4000-a000-000000000008', '10000000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001', false),
  ('6b100000-0000-4000-a000-000000000010', '10000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', true)
on conflict do nothing;

insert into public.kb_deflections (id, org_id, user_id, query, article_ids, created_at) values
  ('6b200000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001',
   'Outlook asks for my password again and again since I changed it on Monday', '{6b100000-0000-4000-a000-000000000005}', now() - interval '5 days'),
  ('6b200000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000006',
   'I am locked out of my account after typing the wrong password', '{6b100000-0000-4000-a000-000000000001}', now() - interval '3 days'),
  ('6b200000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000001',
   'Sage says licence already in use and I cannot open the payroll', '{6b100000-0000-4000-a000-000000000010}', now() - interval '1 day')
on conflict do nothing;
