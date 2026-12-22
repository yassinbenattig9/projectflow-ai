import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

/// Same tokens as apps/web/src/styles.css: paper / fg / line / mute / surface / ink, navy for "handled", rose for urgency.
class Pf extends ThemeExtension<Pf> {
  const Pf({required this.paper, required this.fg, required this.line, required this.mute, required this.surface,
      required this.ink, required this.onInk, required this.navy, required this.roseInk, required this.ok, required this.warn});
  final Color paper, fg, line, mute, surface, ink, onInk, navy, roseInk, ok, warn;
  static const rose = Color(0xFFFF4F6D);

  static const light = Pf(paper: Color(0xFFFAFAFA), fg: Color(0xFF0E1A2B), line: Color(0x290E1A2B), mute: Color(0xFF5B6576),
      surface: Colors.white, ink: Color(0xFF0E1A2B), onInk: Colors.white, navy: Color(0xFF0E1A2B), roseInk: Color(0xFFD6284A),
      ok: Color(0xFF14915B), warn: Color(0xFFB45309));
  static const dark = Pf(paper: Color(0xFF0A111C), fg: Color(0xFFE8ECF2), line: Color(0x29FFFFFF), mute: Color(0xFF9AA6BA),
      surface: Color(0xFF111B2A), ink: Color(0xFFE8ECF2), onInk: Color(0xFF0A111C), navy: Color(0xFF15233A), roseInk: Color(0xFFFF7A90),
      ok: Color(0xFF5FD3A0), warn: Color(0xFFF2B45A));

  static Pf of(BuildContext c) => Theme.of(c).extension<Pf>()!;

  @override
  Pf copyWith() => this;
  @override
  Pf lerp(Pf? other, double t) => t < .5 ? this : (other ?? this);
}

ThemeData buildTheme(Pf p, Brightness b) {
  final text = GoogleFonts.instrumentSansTextTheme(ThemeData(brightness: b).textTheme).apply(bodyColor: p.fg, displayColor: p.fg);
  OutlineInputBorder border(Color c) => OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: c));
  return ThemeData(
    brightness: b,
    scaffoldBackgroundColor: p.paper,
    colorScheme: ColorScheme.fromSeed(seedColor: p.ink, brightness: b, surface: p.surface, primary: p.ink, onPrimary: p.onInk),
    textTheme: text,
    extensions: [p],
    appBarTheme: AppBarTheme(backgroundColor: p.paper, foregroundColor: p.fg, elevation: 0, scrolledUnderElevation: 0),
    // no titleTextStyle: it would also shrink the expanded large titles (SliverAppBar.large)
    dividerColor: p.line,
    cardTheme: CardThemeData(color: p.surface, elevation: 0, margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: p.line))),
    inputDecorationTheme: InputDecorationTheme(filled: true, fillColor: p.surface, border: border(p.line), enabledBorder: border(p.line),
        focusedBorder: border(Pf.rose), labelStyle: TextStyle(color: p.mute)),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(backgroundColor: p.ink, foregroundColor: p.onInk,
        minimumSize: const Size(48, 52), textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)))),
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(foregroundColor: p.fg, side: BorderSide(color: p.line),
        minimumSize: const Size(48, 52), textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)))),
    navigationBarTheme: NavigationBarThemeData(backgroundColor: p.paper, surfaceTintColor: Colors.transparent, indicatorColor: p.ink.withValues(alpha: .08),
        labelTextStyle: WidgetStatePropertyAll(TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: p.fg))),
    segmentedButtonTheme: SegmentedButtonThemeData(style: SegmentedButton.styleFrom(selectedBackgroundColor: p.ink, selectedForegroundColor: p.onInk,
        side: BorderSide(color: p.line), minimumSize: const Size(0, 44))),
    bottomSheetTheme: BottomSheetThemeData(backgroundColor: p.paper, surfaceTintColor: Colors.transparent, showDragHandle: true,
        shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24)))),
    snackBarTheme: SnackBarThemeData(backgroundColor: p.ink, contentTextStyle: TextStyle(color: p.onInk), actionTextColor: Pf.rose),
  );
}

/// Headline with one accented italic word, like the web PageHeader ("Your *work*.").
Widget accentTitle(BuildContext c, String plain, String accent) {
  final p = Pf.of(c);
  return Text.rich(TextSpan(style: Theme.of(c).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -.8), children: [
    TextSpan(text: plain),
    TextSpan(text: accent, style: GoogleFonts.newsreader(fontStyle: FontStyle.italic, color: p.roseInk, fontWeight: FontWeight.w500)),
  ]));
}
