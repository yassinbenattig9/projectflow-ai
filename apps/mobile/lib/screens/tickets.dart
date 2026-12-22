import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api.dart';
import '../i18n.dart';
import '../theme.dart';
import 'ticket_detail.dart';
import 'widgets.dart';

/// List pattern: search on top, Mine / All segments for staff, grouped rows. New request opens a full-height sheet.
class TicketsScreen extends StatefulWidget {
  const TicketsScreen({super.key});
  @override
  State<TicketsScreen> createState() => _TicketsScreenState();
}

class _TicketsScreenState extends State<TicketsScreen> {
  List<Map<String, dynamic>>? rows;
  Object? error;
  String q = '';
  bool mine = false;

  @override
  void initState() { super.initState(); load(); }

  Future<void> load() async {
    try {
      var query = db.from('tickets').select('id, number, title, status, priority, created_at').eq('org_id', me!.orgId).not('status', 'in', '(closed,cancelled)');
      if (mine) query = query.eq('assignee_id', me!.id);
      final data = await query.order('created_at', ascending: false).limit(100);
      setState(() { rows = data; error = null; });
    } catch (e) {
      setState(() => error = e);
    }
  }

  void newRequest() {
    HapticFeedback.lightImpact();
    showModalBottomSheet(context: context, isScrollControlled: true, useSafeArea: true, showDragHandle: true, builder: (_) => const NewRequestSheet())
        .then((_) => load());
  }

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    final shown = rows?.where((r) => q.isEmpty || '${r['title']} ${ticketRef(r['number'])}'.toLowerCase().contains(q.toLowerCase())).toList();
    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(
        heroTag: 'new', backgroundColor: p.ink, foregroundColor: p.onInk, elevation: 2,
        onPressed: newRequest, icon: const Icon(Icons.add), label: Text(t('New request')),
      ),
      body: PfPage(
        title: t('Open '), accent: t('requests.'), onRefresh: load,
        slivers: [
          sliver(Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
            child: SearchBar(
              hintText: t('Search tickets'), leading: const Icon(Icons.search), elevation: const WidgetStatePropertyAll(0),
              backgroundColor: WidgetStatePropertyAll(p.line), constraints: const BoxConstraints(minHeight: 48),
              onChanged: (v) => setState(() => q = v),
            ),
          )),
          if (me!.isStaff) sliver(Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
            child: SegmentedButton<bool>(
              showSelectedIcon: false,
              segments: [ButtonSegment(value: false, label: Text(t('All open'))), ButtonSegment(value: true, label: Text(t('Assigned to me')))],
              selected: {mine}, onSelectionChanged: (s) { setState(() { mine = s.first; rows = null; }); load(); },
            ),
          )),
          sliver(const SizedBox(height: 12)),
          if (error != null) sliver(EmptyCard(icon: Icons.wifi_off, title: t("Couldn't load tickets"), body: errorText(error!), action: t('Try again'), onAction: load))
          else if (shown == null) sliver(const SkeletonGroup(rows: 6))
          else if (shown.isEmpty) sliver(q.isEmpty
              ? EmptyCard(icon: Icons.inbox_outlined, title: t('No tickets.'), body: t('Requests you raise or work on show up here.'), action: t('New request'), onAction: newRequest)
              : EmptyCard(icon: Icons.search_off, title: t('No match for "{q}"', {'q': q})))
          else sliver(InsetGroup(children: [
            for (final r in shown) Row2(
              title: r['title'],
              leading: Icon(r['priority'] == 'critical' ? Icons.local_fire_department_outlined : Icons.confirmation_number_outlined, size: 22,
                  color: r['priority'] == 'critical' ? Pf.rose : p.mute),
              meta: Row(children: [Text(ticketRef(r['number'])), const Text('  ·  '), Flexible(child: Text(t(r['status']).replaceAll('_', ' '), overflow: TextOverflow.ellipsis)),
                if (r['priority'] == 'critical' || r['priority'] == 'high') ...[const Text('   '), PriorityMark(r['priority'])]]),
              onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => TicketDetail(r['id']))).then((_) => load()),
            ),
          ])),
          sliver(const SizedBox(height: 72)), // clear the floating button
        ],
      ),
    );
  }
}

/// Form pattern in a sheet: labelled fields, validation on blur, one verb-first primary action pinned above the keyboard.
class NewRequestSheet extends StatefulWidget {
  const NewRequestSheet({super.key});
  @override
  State<NewRequestSheet> createState() => _NewRequestSheetState();
}

class _NewRequestSheetState extends State<NewRequestSheet> {
  final title = TextEditingController(), body = TextEditingController(), titleFocus = FocusNode();
  String? titleError;
  bool busy = false;

  @override
  void initState() {
    super.initState();
    titleFocus.addListener(() { if (!titleFocus.hasFocus) validate(); }); // blur-first validation
    title.addListener(() { if (titleError != null) setState(() => titleError = null); }); // clear on edit
  }

  bool validate() {
    final ok = title.text.trim().length >= 3;
    setState(() => titleError = ok ? null : t('Give it a short title, at least 3 characters.'));
    return ok;
  }

  Future<void> send() async {
    if (!validate()) return;
    setState(() => busy = true);
    try {
      final row = await db.from('tickets').insert({'org_id': me!.orgId, 'requester_id': me!.id, 'title': title.text.trim(),
        'description': body.text.trim(), 'priority': 'normal'}).select('id').single();
      callApi('/ai/tickets/${row['id']}/estimate', {}).ignore();
      HapticFeedback.mediumImpact();
      if (mounted) { toast(context, t('Request sent.')); Navigator.pop(context); }
    } catch (e) {
      if (mounted) toast(context, errorText(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(padding: const EdgeInsets.fromLTRB(20, 0, 20, 16), child: Text(t('New request'),
              style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -.5))),
          Padding(padding: const EdgeInsets.symmetric(horizontal: 20), child: TextField(
            controller: title, focusNode: titleFocus, autofocus: true, maxLength: 140, textInputAction: TextInputAction.next,
            textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(labelText: t('Title'), errorText: titleError, counterText: ''),
          )),
          const SizedBox(height: 12),
          Padding(padding: const EdgeInsets.symmetric(horizontal: 20), child: TextField(
            controller: body, minLines: 4, maxLines: 8, textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(labelText: t('Describe the problem'), alignLabelWithHint: true,
                helperText: t('What happened, since when, and who is affected.')),
          )),
          SafeArea(top: false, child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 16, 20, 12),
            child: FilledButton(onPressed: busy ? null : send, child: busy
                ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : Text(t('Send request'))),
          )),
        ]),
      );
}
