-- Project docs demo content for Atlas Group: a small handbook for the warehouse scanner rollout (one sub-page,
-- one earlier version) and a runbook for the quarter-end close. No attachments: seeding Storage objects needs the
-- Storage API, and metadata without its object would be a broken file. Idempotent: fixed ids, on conflict do nothing.

insert into public.project_docs (id, org_id, project_id, parent_id, title, created_by, updated_by, created_at, updated_at, body) values
('70d00000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', null,
 'Rollout plan', '10000000-0000-4000-a000-000000000005', '10000000-0000-4000-a000-000000000004',
 now() - interval '20 days', now() - interval '2 days', $md$
Replace the 40 legacy handhelds in both warehouses with Android scanners running the stock app.

## Waves

| Wave | Site | Devices | Go-live |
|---|---|---|---|
| 1 | North | 22 | After the Wi-Fi fixes in aisle 7 |
| 2 | South | 18 | Two weeks after wave 1 |

## Definition of done

- [x] Devices enrolled in MDM with the kiosk profile
- [ ] Every picker trained before their wave
- [ ] Stock API sync verified offline for 30 minutes
- [ ] Old devices wiped and returned to the vendor

Questions go to the project channel, not to individual inboxes.
$md$),
('70d00000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', '70d00000-0000-4000-a000-000000000001',
 'Picker training checklist', '10000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000002',
 now() - interval '9 days', now() - interval '9 days', $md$
Thirty minutes per group of six, on the floor, with real totes.

1. Sign in with the badge, not the old PIN.
2. Scan a location, then the item. The order matters.
3. Short pick: tap **Report shortage** and pick the next line.
4. End of shift: put the scanner back on its cradle so it updates overnight.

> If a scanner shows *Offline* for more than five minutes, raise a ticket under **Devices & printers**.
$md$),
('70d00000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', null,
 'Decisions', '10000000-0000-4000-a000-000000000005', '10000000-0000-4000-a000-000000000005',
 now() - interval '15 days', now() - interval '15 days', $md$
- **Device model:** Zebra TC22, chosen over the cheaper option for battery life across a 10-hour shift.
- **No personal phones** on the floor, even for the stock app.
- **Wave order:** north first, it has the worst Wi-Fi and the most to learn from.
$md$),
('70d00000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000021', null,
 'Close runbook', '10000000-0000-4000-a000-000000000007', '10000000-0000-4000-a000-000000000007',
 now() - interval '8 days', now() - interval '8 days', $md$
## Day 1
Import bank statements for every account and run the matching rules. Anything unmatched over 500 EUR goes to the review queue.

## Day 2
Post the accrual journals from the templates, then the FX revaluation.

## Day 3
Reconciliation sign-off by the controller, then lock the period in SAP.
$md$)
on conflict do nothing;

insert into public.project_doc_versions (id, org_id, doc_id, title, body, edited_by, edited_at, created_at) values
('70d10000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '70d00000-0000-4000-a000-000000000001',
 'Rollout plan', $md$
Replace the 40 legacy handhelds in both warehouses with Android scanners running the stock app, in two waves.

## Definition of done

- Devices enrolled in MDM
- Pickers trained
$md$, '10000000-0000-4000-a000-000000000005', now() - interval '20 days', now() - interval '2 days')
on conflict do nothing;
