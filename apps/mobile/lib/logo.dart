import 'package:flutter/material.dart';

/// ProjectFlow mark: a request comes in and is routed to the right branch (rose node).
/// Light backgrounds get the navy tile (brand/logo-mark.svg); `onDark` draws the bare
/// white glyph for navy/dark backgrounds (brand/logo-mark-dark.svg).
class PfLogo extends StatelessWidget {
  const PfLogo({super.key, this.size = 28, this.onDark = false});

  final double size;
  final bool onDark;

  @override
  Widget build(BuildContext context) => Semantics(
        label: 'ProjectFlow',
        image: true,
        child: CustomPaint(size: Size.square(size), painter: _MarkPainter(onDark)),
      );
}

class _MarkPainter extends CustomPainter {
  const _MarkPainter(this.onDark);
  final bool onDark;

  static const _navy = Color(0xFF0E1A2B);
  static const _rose = Color(0xFFFF4F6D);

  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 32); // drawn in the 32-unit grid of the master SVG
    if (!onDark) {
      canvas.drawRRect(RRect.fromRectAndRadius(const Rect.fromLTWH(0, 0, 32, 32), const Radius.circular(7.5)), Paint()..color = _navy);
    }
    final stroke = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.8
      ..strokeCap = StrokeCap.round;
    canvas.drawPath(
      Path()
        ..moveTo(6.5, 15.5)
        ..lineTo(12, 15.5)
        ..cubicTo(15.2, 15.5, 16.3, 9, 20.5, 9)
        ..lineTo(23, 9)
        ..moveTo(12, 15.5)
        ..cubicTo(15.2, 15.5, 16.3, 22, 20.5, 22),
      stroke,
    );
    canvas.drawCircle(const Offset(23.5, 22), 3.2, Paint()..color = _rose);
  }

  @override
  bool shouldRepaint(_MarkPainter old) => old.onDark != onDark;
}
