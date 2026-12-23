-- Self-serve signup: a signed-in person with an account creates their own workspace from a starter template.
-- They become its admin; the template seeds the catalogue, SLA policies, KB categories, working hours and two
-- example automations, named in the workspace language. Abuse guard: one new workspace per person per 24 hours,
-- at most 3 created in total.
-- @exposes: create_workspace

-- Who created a workspace (null for workspaces created by seeds or the service role). Readable like the rest of the row.
alter table public.organizations add column created_by uuid references public.profiles (id) on delete set null;
create index on public.organizations (created_by, created_at);
-- The workspace language: seeded names use it, and members who never picked a UI language start in it.
alter table public.organizations add column default_lang text not null default 'en' check (default_lang in ('en', 'fr'));
grant update (default_lang) on public.organizations to authenticated; -- org_update policy: leads

-- ═════════════════════════════════════════════ templates
-- Pure data, one JSON document per template: names in English and French, the workspace language picks one.
--   hours: [start, end] (Mon–Fri) · sla: priority → [first response, resolution] minutes
--   apps: [{en, fr, color, types: [[en, fr, default minutes, required level]]}] · kb: [[en, fr, description en, description fr]]
create or replace function public.workspace_template(p_template text)
returns jsonb language sql immutable set search_path = '' as $$
  select case p_template
  -- internal IT: the people who keep a company's accounts, devices and network running
  when 'it' then $j${
    "hours": ["08:00", "18:00"],
    "sla": {"critical": [15, 240], "high": [60, 480], "normal": [240, 1440], "low": [480, 4320]},
    "apps": [
      {"en": "Accounts & access", "fr": "Comptes et accès", "color": "#7cc4a4", "types": [
        ["Password reset or locked account", "Mot de passe oublié ou compte bloqué", 10, 1],
        ["New starter accounts", "Comptes d'un nouvel arrivant", 45, 1],
        ["Access rights change", "Modification des droits d'accès", 20, 1],
        ["Leaver: disable accounts", "Départ : désactivation des comptes", 30, 1]]},
      {"en": "Laptops & devices", "fr": "Ordinateurs et équipements", "color": "#ff6a1a", "types": [
        ["New laptop setup", "Préparation d'un nouvel ordinateur", 120, 1],
        ["Laptop won't start or is slow", "Ordinateur qui ne démarre pas ou lent", 60, 2],
        ["Screen, dock or peripheral request", "Demande d'écran, de station d'accueil ou de périphérique", 20, 1],
        ["Mobile phone setup", "Configuration d'un téléphone mobile", 30, 1]]},
      {"en": "Email & collaboration", "fr": "Messagerie et collaboration", "color": "#5b8def", "types": [
        ["Mailbox or shared mailbox access", "Accès à une boîte mail ou une boîte partagée", 20, 1],
        ["Meetings and video calls", "Réunions et visioconférences", 30, 1],
        ["Spam or phishing report", "Signalement de spam ou d'hameçonnage", 20, 2]]},
      {"en": "Network & VPN", "fr": "Réseau et VPN", "color": "#4fb0c6", "types": [
        ["VPN won't connect", "Le VPN ne se connecte pas", 45, 2],
        ["Wi-Fi or office network issue", "Problème de Wi-Fi ou de réseau au bureau", 45, 2]]},
      {"en": "Software & licences", "fr": "Logiciels et licences", "color": "#8fa7ff", "types": [
        ["Software installation", "Installation d'un logiciel", 30, 1],
        ["Licence request", "Demande de licence", 15, 1],
        ["Business application error", "Erreur dans une application métier", 60, 2]]},
      {"en": "Printers", "fr": "Imprimantes", "color": "#b5a26a", "types": [
        ["Printing or scanning issue", "Problème d'impression ou de numérisation", 30, 1]]}
    ],
    "kb": [
      ["Getting started", "Premiers pas", "Your first day: accounts, laptop and the tools we use.", "Votre premier jour : comptes, ordinateur et outils utilisés."],
      ["Accounts & passwords", "Comptes et mots de passe", "Sign-in, multi-factor authentication and access rights.", "Connexion, double authentification et droits d'accès."],
      ["Devices", "Équipements", "Laptops, screens, phones and printers.", "Ordinateurs, écrans, téléphones et imprimantes."],
      ["Remote work & VPN", "Télétravail et VPN", "Working from home or on the road.", "Travailler depuis chez soi ou en déplacement."],
      ["Security", "Sécurité", "Phishing, lost devices and good habits.", "Hameçonnage, perte d'équipement et bonnes pratiques."]
    ]}$j$::jsonb
  when 'hr' then $j${
    "hours": ["09:00", "17:30"],
    "sla": {"critical": [60, 480], "high": [240, 1440], "normal": [480, 2880], "low": [1440, 7200]},
    "apps": [
      {"en": "Payroll", "fr": "Paie", "color": "#e8b04b", "types": [
        ["Payslip question", "Question sur la fiche de paie", 20, 1],
        ["Payroll error or missing payment", "Erreur de paie ou paiement manquant", 60, 2],
        ["Bank details change", "Changement de coordonnées bancaires", 15, 1]]},
      {"en": "Leave & absence", "fr": "Congés et absences", "color": "#d98bd1", "types": [
        ["Leave balance question", "Question sur le solde de congés", 15, 1],
        ["Sick leave declaration", "Déclaration d'arrêt maladie", 20, 1],
        ["Parental leave", "Congé parental", 45, 2]]},
      {"en": "Arrivals & departures", "fr": "Arrivées et départs", "color": "#7cc4a4", "types": [
        ["New hire onboarding", "Intégration d'un nouvel arrivant", 120, 1],
        ["Contract change", "Modification de contrat", 45, 2],
        ["Resignation or end of contract", "Démission ou fin de contrat", 60, 2]]},
      {"en": "Benefits & expenses", "fr": "Avantages et notes de frais", "color": "#8fa7ff", "types": [
        ["Health cover enrolment", "Adhésion à la mutuelle", 30, 1],
        ["Expense claim", "Note de frais", 20, 1]]},
      {"en": "Employee records", "fr": "Dossier salarié", "color": "#e6a0a0", "types": [
        ["Employment certificate", "Attestation employeur", 15, 1],
        ["Personal details update", "Mise à jour des informations personnelles", 10, 1]]},
      {"en": "Training", "fr": "Formation", "color": "#4fb0c6", "types": [
        ["Training request", "Demande de formation", 30, 1]]}
    ],
    "kb": [
      ["Payroll", "Paie", "Payslips, payment dates and corrections.", "Fiches de paie, dates de versement et corrections."],
      ["Leave & absence", "Congés et absences", "Leave rules, balances and how to ask.", "Règles, soldes et comment faire une demande."],
      ["Benefits", "Avantages", "Health cover, meal vouchers and other benefits.", "Mutuelle, titres-restaurant et autres avantages."],
      ["Policies", "Règlements", "Company policies, handbook and code of conduct.", "Règlement intérieur, livret d'accueil et charte."],
      ["Managers", "Managers", "Hiring, reviews and team changes.", "Recrutement, entretiens et évolutions d'équipe."]
    ]}$j$::jsonb
  when 'facilities' then $j${
    "hours": ["07:00", "19:00"],
    "sla": {"critical": [30, 240], "high": [120, 960], "normal": [480, 2880], "low": [1440, 10080]},
    "apps": [
      {"en": "Building maintenance", "fr": "Maintenance du bâtiment", "color": "#e07a5f", "types": [
        ["Repair request", "Demande de réparation", 120, 2],
        ["Heating or air conditioning", "Chauffage ou climatisation", 90, 2],
        ["Plumbing or leak", "Plomberie ou fuite", 90, 2],
        ["Lighting or electrical fault", "Éclairage ou panne électrique", 60, 2]]},
      {"en": "Cleaning & waste", "fr": "Nettoyage et déchets", "color": "#7cc4a4", "types": [
        ["Cleaning request", "Demande de nettoyage", 30, 1],
        ["Waste or recycling pickup", "Enlèvement de déchets ou recyclage", 20, 1]]},
      {"en": "Workspace & moves", "fr": "Espaces et déménagements", "color": "#5b8def", "types": [
        ["Desk or office move", "Déménagement de poste ou de bureau", 120, 1],
        ["Furniture request", "Demande de mobilier", 60, 1]]},
      {"en": "Security & access", "fr": "Sûreté et accès", "color": "#b5a26a", "types": [
        ["Badge or access card", "Badge ou carte d'accès", 20, 1],
        ["Key request", "Demande de clé", 20, 1],
        ["Visitor registration", "Enregistrement d'un visiteur", 10, 1]]},
      {"en": "Meeting rooms & events", "fr": "Salles de réunion et événements", "color": "#d98bd1", "types": [
        ["Room setup", "Installation d'une salle", 30, 1],
        ["Event support", "Support pour un événement", 120, 1]]},
      {"en": "Mail & deliveries", "fr": "Courrier et livraisons", "color": "#9a9a9a", "types": [
        ["Parcel or delivery", "Colis ou livraison", 15, 1]]}
    ],
    "kb": [
      ["Building guide", "Guide du bâtiment", "Floors, rooms, parking and opening hours.", "Étages, salles, parking et horaires d'ouverture."],
      ["Health & safety", "Santé et sécurité", "Emergency procedures, first aid and contacts.", "Procédures d'urgence, premiers secours et contacts."],
      ["Workspace requests", "Demandes d'aménagement", "Moves, furniture and room bookings.", "Déménagements, mobilier et réservation de salles."],
      ["Visitors & deliveries", "Visiteurs et livraisons", "Welcoming guests and receiving parcels.", "Accueillir des visiteurs et recevoir des colis."]
    ]}$j$::jsonb
  -- design, consulting, architecture and engineering firms
  when 'services' then $j${
    "hours": ["09:00", "18:30"],
    "sla": {"critical": [30, 240], "high": [120, 960], "normal": [480, 2880], "low": [1440, 7200]},
    "apps": [
      {"en": "Client projects", "fr": "Projets clients", "color": "#ff6a1a", "types": [
        ["New project setup (folders, access)", "Création d'un projet (dossiers, accès)", 60, 1],
        ["Client or partner file exchange", "Échange de fichiers avec un client ou partenaire", 20, 1],
        ["Project archive or restore", "Archivage ou restauration d'un projet", 45, 2]]},
      {"en": "Devices & licences", "fr": "Postes et licences", "color": "#8fa7ff", "types": [
        ["Workstation slow or crashing", "Poste lent ou qui plante", 60, 2],
        ["CAD / BIM licence (AutoCAD, Revit, ArchiCAD)", "Licence CAO / BIM (AutoCAD, Revit, ArchiCAD)", 30, 2],
        ["Adobe or design software licence", "Licence Adobe ou logiciel de design", 15, 1],
        ["New laptop or workstation", "Nouvel ordinateur ou station de travail", 120, 1]]},
      {"en": "File servers & shared drives", "fr": "Serveurs de fichiers et partages", "color": "#4fb0c6", "types": [
        ["Restore a deleted or overwritten file", "Restaurer un fichier supprimé ou écrasé", 30, 2],
        ["Folder access", "Accès à un dossier", 15, 1],
        ["Drive full or sync issue", "Partage plein ou problème de synchronisation", 45, 2]]},
      {"en": "Printers & plotters", "fr": "Imprimantes et traceurs", "color": "#b5a26a", "types": [
        ["Plotter or large-format print issue", "Problème de traceur ou d'impression grand format", 45, 2],
        ["Printing or scanning issue", "Problème d'impression ou de numérisation", 20, 1]]},
      {"en": "Site & field equipment", "fr": "Matériel de chantier et terrain", "color": "#e07a5f", "types": [
        ["Tablet, laser measure or camera issue", "Problème de tablette, télémètre ou appareil photo", 45, 1],
        ["Equipment booking", "Réservation de matériel", 15, 1]]},
      {"en": "Access requests", "fr": "Demandes d'accès", "color": "#7cc4a4", "types": [
        ["New starter or freelancer accounts", "Comptes d'un nouvel arrivant ou d'un freelance", 45, 1],
        ["Remote access / VPN", "Accès à distance / VPN", 30, 2],
        ["Password reset or locked account", "Mot de passe oublié ou compte bloqué", 10, 1]]}
    ],
    "kb": [
      ["Getting started", "Premiers pas", "Accounts, workstation and where project files live.", "Comptes, poste de travail et emplacement des fichiers projets."],
      ["Project files", "Fichiers projets", "Folder structure, naming and sharing with clients.", "Arborescence, nommage et partage avec les clients."],
      ["Software & licences", "Logiciels et licences", "CAD, BIM and design tools: how to get and use them.", "CAO, BIM et outils de design : les obtenir et les utiliser."],
      ["Printing & plotting", "Impression et traçage", "Printers, plotters and paper sizes.", "Imprimantes, traceurs et formats de papier."],
      ["Working on site", "Travailler sur le terrain", "Equipment, remote access and syncing from site.", "Matériel, accès à distance et synchronisation depuis le terrain."]
    ]}$j$::jsonb
  when 'generic' then $j${
    "hours": ["09:00", "18:00"],
    "sla": {"critical": [60, 480], "high": [240, 1440], "normal": [480, 2880], "low": [1440, 7200]},
    "apps": [
      {"en": "General", "fr": "Général", "color": "#9a9a9a", "types": [
        ["Question", "Question", 30, 1], ["Request", "Demande", 60, 1], ["Something is broken", "Quelque chose ne fonctionne pas", 90, 2],
        ["Access request", "Demande d'accès", 20, 1]]}
    ],
    "kb": [
      ["Getting started", "Premiers pas", "First steps for new colleagues.", "Les premiers pas pour les nouveaux arrivants."],
      ["FAQ", "FAQ", "Answers to the questions we hear most.", "Les réponses aux questions les plus fréquentes."]
    ]}$j$::jsonb
  end;
$$;
revoke execute on function public.workspace_template(text) from public, anon, authenticated;

-- ═════════════════════════════════════════════ create_workspace
-- Returns the new organization's id. The caller becomes its only admin. p_lang: the workspace language ('en' or 'fr').
create or replace function public.create_workspace(p_name text, p_time_zone text, p_template text, p_lang text default 'en')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_lang text := case when p_lang = 'fr' then 'fr' else 'en' end;
  v_tpl jsonb := public.workspace_template(p_template);
  v_base text;
  v_slug text;
  v_org uuid;
  v_app uuid;
  v_prev text := coalesce(current_setting('pf.system', true), '');
  a jsonb; ty jsonb; k jsonb; p text;
  i integer := 0;
begin
  if v_uid is null then raise exception 'sign in to create a workspace'; end if;
  if char_length(v_name) not between 2 and 80 then raise exception 'workspace name must be 2 to 80 characters'; end if;
  -- at least 2 letters or digits: strip whitespace, punctuation, symbols and emoji (joiners and variation selectors too)
  if char_length(regexp_replace(v_name, '[[:space:][:punct:]$+<=>^`|~\u00a0-\u00bf\u2000-\u2bff\u3000-\u303f\ufe00-\ufe0f\U0001f000-\U0001faff]', '', 'g')) < 2 then
    raise exception 'workspace name needs at least 2 letters or digits';
  end if;
  if v_tpl is null then raise exception 'unknown workspace template'; end if;

  -- profile row (the auth trigger normally made it), locked so two tabs can't both pass the limits below
  insert into public.profiles (id, full_name)
  select u.id, coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'), ''), nullif(split_part(coalesce(u.email, ''), '@', 1), ''), 'New user')
  from auth.users u where u.id = v_uid
  on conflict (id) do nothing;
  perform 1 from public.profiles where id = v_uid for update;
  if not found then raise exception 'sign in to create a workspace'; end if;

  if exists (select 1 from public.organizations where created_by = v_uid and created_at > now() - interval '24 hours') then
    raise exception 'you created a workspace less than a day ago: try again tomorrow';
  end if;
  if (select count(*) from public.organizations where created_by = v_uid) >= 3 then
    raise exception 'you have reached the limit of 3 workspaces';
  end if;

  -- slug: the name in ascii, then a random suffix while it's taken
  v_base := btrim(regexp_replace(translate(lower(v_name), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'), '[^a-z0-9]+', '-', 'g'), '-');
  v_base := coalesce(nullif(btrim(left(v_base, 40), '-'), ''), 'workspace');
  v_slug := v_base;
  loop
    begin
      insert into public.organizations (name, slug, timezone, work_start, work_end, default_lang, created_by)
      values (v_name, v_slug, coalesce(nullif(btrim(p_time_zone), ''), 'UTC'),
              (v_tpl->'hours'->>0)::time, (v_tpl->'hours'->>1)::time, v_lang, v_uid)
      returning id into v_org;
      exit;
    exception when unique_violation then
      i := i + 1;
      if i > 10 then raise; end if;
      v_slug := v_base || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
    end;
  end loop;

  perform set_config('pf.system', 'on', true); -- the creator becomes admin without an existing admin to grant it
  insert into public.memberships (org_id, user_id, role) values (v_org, v_uid, 'admin');

  for a in select x from jsonb_array_elements(v_tpl->'apps') x loop
    insert into public.applications (org_id, name, color) values (v_org, a->>v_lang, a->>'color') returning id into v_app;
    for ty in select x from jsonb_array_elements(a->'types') x loop
      insert into public.intervention_types (org_id, application_id, name, default_minutes, required_level)
      values (v_org, v_app, ty->>(case v_lang when 'fr' then 1 else 0 end), (ty->>2)::integer, (ty->>3)::smallint);
    end loop;
  end loop;

  for p in select jsonb_object_keys(v_tpl->'sla') loop
    insert into public.sla_policies (org_id, priority, first_response_minutes, resolution_minutes)
    values (v_org, p::public.priority, (v_tpl->'sla'->p->>0)::integer, (v_tpl->'sla'->p->>1)::integer);
  end loop;

  i := 0;
  for k in select x from jsonb_array_elements(v_tpl->'kb') x loop
    insert into public.kb_categories (org_id, name, description, position)
    values (v_org, k->>(case v_lang when 'fr' then 1 else 0 end), k->>(case v_lang when 'fr' then 3 else 2 end), i);
    i := i + 1;
  end loop;

  insert into public.automation_rules (org_id, name, trigger, conditions, actions, created_by) values
    (v_org, case v_lang when 'fr' then 'Prévenir les managers des tickets critiques' else 'Tell managers about critical tickets' end,
     '{"type": "ticket_created"}', '[{"field": "priority", "op": "is", "value": ["critical"]}]',
     jsonb_build_array(jsonb_build_object('type', 'notify', 'to', jsonb_build_array('managers'), 'message',
       case v_lang when 'fr' then 'Un ticket critique vient d''arriver.' else 'A critical ticket just came in.' end)), v_uid),
    (v_org, case v_lang when 'fr' then 'Alerter avant le dépassement du SLA' else 'Warn before an SLA is missed' end,
     '{"type": "ticket_sla_at_risk", "percent": 80}', '[]',
     jsonb_build_array(jsonb_build_object('type', 'notify', 'to', jsonb_build_array('assignee', 'managers'), 'message',
       case v_lang when 'fr' then 'Ce ticket a consommé 80 % de son délai.' else 'This ticket has used 80% of its time.' end)), v_uid);
  perform set_config('pf.system', v_prev, true);

  return v_org;
end $$;
revoke execute on function public.create_workspace(text, text, text, text) from public, anon;
grant execute on function public.create_workspace(text, text, text, text) to authenticated, service_role;
