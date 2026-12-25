This agreement is part of the [terms](page:terms). It applies as soon as a customer stores personal data in ProjectFlow, under article 28 of Regulation (EU) 2016/679 (GDPR). The customer is the controller, or acts on behalf of one. {name} is its processor ("we").

## 1. Instructions

We process the data only to provide the service, on the customer's instructions: these terms, the workspace settings and its written requests. If a law requires other processing, we tell the customer first unless that law forbids it. If an instruction seems to breach the GDPR, we say so immediately.

## 2. Confidentiality and security

Only people who need the data can reach it, and they are bound to confidentiality. We apply the measures in annex 2 and may change them without lowering the level of protection.

## 3. Other processors

The customer authorises the providers in annex 3. We bind them by contract to equivalent obligations and remain liable for their work.

We announce any addition or replacement by email to the administrators at least 30 days before. The customer can object within that time for a serious reason. If no solution is found, it can cancel and is refunded for the unused period.

## 4. Transfers outside the European Union

Stored data stays in Frankfurt. Some providers process data in other countries, in particular the United States: these transfers rely on the safeguards listed in annex 3.

## 5. People's rights

The app's tools let the customer export, correct and delete data. If someone writes to us directly, we pass the request on to the customer. We help if it cannot answer alone.

## 6. Personal data breach

We tell the administrators without undue delay, and at the latest 48 hours after becoming aware of a breach affecting their data. We say what we know: its nature, the data and people concerned, the likely consequences and the measures taken. We then add to it.

## 7. Help and audits

We help the customer carry out an impact assessment or consult the supervisory authority, for matters relating to the service. We provide the information that shows this agreement is respected. The customer can have an audit carried out at its own cost, once a year or after a breach, with 30 days' notice and respecting other customers' confidentiality.

## 8. End of the contract

The customer can export its data. Deleting a workspace makes it read-only for 14 days, during which an administrator can restore it. The data and files are then erased from the live database. The host's backups disappear at the end of their cycle.

## Annex 1: description of the processing

- **Subject:** providing software to manage requests, projects and time.
- **Duration:** that of the contract, until the data is deleted.
- **Operations:** recording, organising, consulting, sending email, AI suggestions, deletion.
- **People concerned:** users of the workspace, customers and contacts who send it requests, people mentioned in the content.
- **Data:** identity, contact details, role, requests, messages, files, tasks, hours, leave, activity logs.
- **Sensitive data:** the service is not designed for it, health data in particular. The customer avoids storing any.

## Annex 2: security measures

- Customers separated by rules applied in the database on every read and write, and checked by automated tests.
- Rights by role: requester, agent, manager, administrator.
- Encryption in transit (TLS) and at rest (AES-256, by Supabase).
- Passwords stored as bcrypt hashes. API keys stored as hashes.
- Files in private storage, readable only by people who can see the item they are attached to.
- Log of configuration changes and approvals.
- AI output checked before use, rate limits and monthly caps.
- Automatic search for secrets and vulnerable dependencies on every code change.

## Annex 3: processors

Details read on the official sites on {checked}.

{subprocessors}
