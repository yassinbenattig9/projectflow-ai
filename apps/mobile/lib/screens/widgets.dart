import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '../api.dart';
import '../i18n.dart';
import '../main.dart';
import '../theme.dart';
import 'notifications.dart';

/// Motion tokens (ux skills: 150 / 200 / 300 ms, ease-out in, ease-in out); zero when the OS asks for reduced motion.
Duration motion(BuildContext c, [int ms = 200]) => MediaQuery.disableAnimationsOf(c) ? Duration.zero : Duration(milliseconds: ms);

/// iOS-style screen: large title that collapses into the bar on scroll, pull to refresh, content as slivers.
class PfPage extends StatelessWidget {
  const PfPage({super.key, required this.title, required this.accent, required this.slivers, this.onRefresh, this.actions = const [], this.bottom, this.root = true});
  final String title, accent;
  final List<Widget> slivers, actions;
  final Future<void> Function()? onRefresh;
  final PreferredSizeWidget? bottom;
  /// Tab roots carry the bell and the account button; pushed screens only their own actions.
  final bool root;

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    final view = CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
      slivers: [
        SliverAppBar.large(
          backgroundColor: p.paper, surfaceTintColor: Colors.transparent,
          // collapsed: plain title; expanded: the house headline with the italic rose word
          title: _TwoTone(title, accent),
          actions: [...actions, if (root) ...[const NotesBell(), IconButton(tooltip: t('Settings'), icon: CircleAvatar(radius: 15, backgroundColor: p.line,
              child: Text(initials(me?.name ?? ''), style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: p.fg))),
              onPressed: () => showSettings(context))], const SizedBox(width: 8)],
          bottom: bottom,
        ),
        ...slivers,
        const SliverToBoxAdapter(child: SizedBox(height: 32)),
      ],
    );
    return onRefresh == null ? view : RefreshIndicator.adaptive(onRefresh: onRefresh!, edgeOffset: 120, child: view);
  }
}

String initials(String n) => n.split(' ').where((w) => w.isNotEmpty).take(2).map((w) => w[0]).join().toUpperCase();

class _TwoTone extends StatelessWidget {
  const _TwoTone(this.plain, this.accent);
  final String plain, accent;
  @override
  Widget build(BuildContext context) => Text.rich(TextSpan(
        style: const TextStyle(fontWeight: FontWeight.w600, letterSpacing: -.6),
        children: [TextSpan(text: plain), TextSpan(text: accent, style: GoogleFonts.newsreader(fontStyle: FontStyle.italic, fontWeight: FontWeight.w500, color: Pf.of(context).roseInk))],
      ));
}

/// Section label above a grouped list ("OVERDUE · 2").
class SectionLabel extends StatelessWidget {
  const SectionLabel(this.text, {super.key, this.count, this.urgent = false});
  final String text;
  final int? count;
  final bool urgent;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(32, 20, 32, 8),
      child: Text('${text.toUpperCase()}${count == null ? '' : '  ·  $count'}',
          style: TextStyle(fontSize: 12, letterSpacing: .8, fontWeight: FontWeight.w600, color: urgent ? p.roseInk : p.mute)),
    );
  }
}

/// Inset grouped list (Settings-app style): one rounded L1 surface, hairlines between rows.
class InsetGroup extends StatelessWidget {
  const InsetGroup({super.key, required this.children, this.indent = 56});
  final List<Widget> children;
  final double indent;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(16),
        child: DecoratedBox(
          decoration: BoxDecoration(color: p.surface, border: Border.all(color: p.line), borderRadius: BorderRadius.circular(16)),
          child: Column(children: [
            for (var i = 0; i < children.length; i++) ...[
              if (i > 0) Divider(height: 1, thickness: .5, indent: indent, color: p.line),
              children[i],
            ],
          ]),
        ),
      ),
    );
  }
}

/// One row of a grouped list: leading glyph, primary text at body size, meta line, chevron as resting affordance.
class Row2 extends StatelessWidget {
  const Row2({super.key, required this.title, this.meta, this.leading, this.trailing, this.onTap, this.chevron = true});
  final String title;
  final Widget? meta, leading, trailing;
  final VoidCallback? onTap;
  final bool chevron;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return Semantics(button: onTap != null, child: InkWell(
      onTap: onTap == null ? null : () { HapticFeedback.selectionClick(); onTap!(); },
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 64),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
          child: Row(children: [
            SizedBox(width: 28, child: Center(child: leading)),
            const SizedBox(width: 12),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 16, height: 1.3, fontWeight: FontWeight.w500)),
              if (meta != null) Padding(padding: const EdgeInsets.only(top: 3), child: DefaultTextStyle.merge(style: TextStyle(fontSize: 13, color: p.mute), child: meta!)),
            ])),
            ?trailing,
            if (chevron && onTap != null) Icon(Icons.chevron_right, size: 20, color: p.mute.withValues(alpha: .6)),
          ]),
        ),
      ),
    ));
  }
}

/// Priority as a small dot + word (never colour alone); only high/critical are rose.
class PriorityMark extends StatelessWidget {
  const PriorityMark(this.priority, {super.key});
  final String priority;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    final hot = priority == 'critical' || priority == 'high';
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Container(width: 7, height: 7, decoration: BoxDecoration(shape: BoxShape.circle, color: hot ? Pf.rose : p.mute.withValues(alpha: .45))),
      const SizedBox(width: 6),
      Text(t(priority), style: TextStyle(color: hot ? p.roseInk : p.mute, fontWeight: hot ? FontWeight.w600 : FontWeight.w400)),
    ]);
  }
}

/// Status chip used on detail headers.
class Pill extends StatelessWidget {
  const Pill(this.value, {super.key, this.urgent = false});
  final String value;
  final bool urgent;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(color: urgent ? Pf.rose.withValues(alpha: .12) : p.line, borderRadius: BorderRadius.circular(99)),
      child: Text(t(value).replaceAll('_', ' '), style: TextStyle(fontSize: 12.5, color: urgent ? p.roseInk : p.fg, fontWeight: FontWeight.w500)),
    );
  }
}

/// Empty / error state inside the list frame, with an optional verb-first action.
class EmptyCard extends StatelessWidget {
  const EmptyCard({super.key, required this.icon, required this.title, this.body, this.action, this.onAction});
  final IconData icon;
  final String title;
  final String? body, action;
  final VoidCallback? onAction;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return InsetGroup(children: [Padding(
      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 36),
      child: Column(children: [
        Icon(icon, size: 30, color: p.mute),
        const SizedBox(height: 12),
        Text(title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
        if (body != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(body!, textAlign: TextAlign.center, style: TextStyle(color: p.mute, height: 1.4))),
        if (action != null) Padding(padding: const EdgeInsets.only(top: 16), child: FilledButton.tonal(onPressed: onAction, child: Text(action!))),
      ]),
    )]);
  }
}

/// Skeleton rows while loading (> 1 s lists; ux loaders skill), inside the same grouped frame.
class SkeletonGroup extends StatelessWidget {
  const SkeletonGroup({super.key, this.rows = 4});
  final int rows;
  @override
  Widget build(BuildContext context) {
    final c = Pf.of(context).line;
    Widget bar(double w, double h) => Container(width: w, height: h, decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(6)));
    return Semantics(label: t('Loading'), child: InsetGroup(children: [
      for (var i = 0; i < rows; i++) Padding(padding: const EdgeInsets.all(16), child: Row(children: [
        bar(28, 28), const SizedBox(width: 12),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [bar(double.infinity, 14), const SizedBox(height: 8), bar(90, 11)])),
      ])),
    ]));
  }
}

void toast(BuildContext context, String text) => ScaffoldMessenger.of(context)
  ..hideCurrentSnackBar()
  ..showSnackBar(SnackBar(content: Text(text), behavior: SnackBarBehavior.floating, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12))));

Widget sliver(Widget w) => SliverToBoxAdapter(child: w);

String _unit(String u) => lang.value == 'fr' ? const {'m': ' min', 'h': ' h', 'd': ' j'}[u]! : u;

/// "45m", "3h 20m", "2.5d": same as the web duration().
String duration(num minutes) {
  final m = minutes.round();
  if (m < 60) return '$m${_unit('m')}';
  if (m < 1440) return '${m ~/ 60}${_unit('h')}${m % 60 > 0 ? ' ${m % 60}${_unit('m')}' : ''}';
  final d = (m / 1440 * 10).round() / 10, txt = d == d.roundToDouble() ? '${d.round()}' : '$d';
  return '${lang.value == 'fr' ? txt.replaceAll('.', ',') : txt}${_unit('d')}';
}

/// "just now", "5m ago", "in 2h": same as the web ago().
String ago(String iso, [DateTime? now]) {
  final s = (now ?? DateTime.now()).difference(DateTime.parse(iso)).inSeconds;
  if (s.abs() < 60) return s >= 0 ? t('just now') : t('in {x}', {'x': '<1${_unit('m')}'});
  final m = (s.abs() / 60).round(), h = (s.abs() / 3600).round(), d = (s.abs() / 86400).round();
  final x = m < 60 ? '$m${_unit('m')}' : h < 24 ? '$h${_unit('h')}' : '$d${_unit('d')}';
  return s >= 0 ? t('{x} ago', {'x': x}) : t('in {x}', {'x': x});
}
