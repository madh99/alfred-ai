/// 1.89.0 (Server v1980, Owner 29.11.: „wann kommt die Übersicht in der App und im Web?“) — Spec Schwachstellen-Überwachung §3.6
/// Etappe C: Lage mit Ampel und Kennzahlen, Liste je Komponente (Handlungsbedarf zuerst), Detail mit jeder CVE. Nur lesend.
/// Daten: /api/geraete/sicherheit und /api/geraete/sicherheit/:id (gleiche Auswertung wie die Web-Seite „Sicherheit“).
library;

import 'package:flutter/material.dart';
import 'aufgaben.dart' show JsonAbruf;
import 'markdown.dart' show oeffneLink;

const stufen = ['kritisch', 'hoch', 'mittel', 'niedrig'];

Color stufeFarbe(ThemeData t, String? s) => switch (s) {
  'kritisch' => t.colorScheme.error,
  'hoch' => Colors.orange.shade700,
  'mittel' => Colors.amber.shade600,
  _ => t.colorScheme.outline,
};

String zeitKurz(String? iso) {
  final d = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (d == null) return '—';
  String z(int n) => n.toString().padLeft(2, '0');
  return '${d.day}.${d.month}. ${z(d.hour)}:${z(d.minute)}';
}

String prozent(num? x) => x == null ? '—' : '${(x * 100).toStringAsFixed(x < 0.1 ? 1 : 0)} %';

/// EPSS mit Perzentil (Anteil aller CVEs mit niedrigerer Wahrscheinlichkeit), z. B. „EPSS 42 % · Perzentil 97“
/// 1.92.0 — Stand der automatischen Change-Planung (A2) im Detail
String planungText(Map<String, dynamic>? p) {
  if (p == null) return '';
  const art = {'geplant': 'geplant', 'ohne_wirkung': 'kein Fix beim Hersteller', 'ohne_change': 'Planung ohne Change', 'nur_auf_anforderung': 'nur auf Anforderung', 'nur_hauptversion': 'Fix nur mit neuer Hauptversion'};
  final geprueft = p['geprueft'] is String ? '\nGeprüft: ${p['geprueft']}' : '';
  return 'Automatische Planung: ${art[p['art']] ?? p['art']} — ${p['text'] ?? ''}$geprueft';
}

/// 1.93.0 — v1994 Owner 02.12.: von Alfred genannte Lösungswege einer Ablehnung (höchstens 3)
List<String> planungWege(Map<String, dynamic>? p) => ((p?['wege'] as List<dynamic>?) ?? []).whereType<String>().take(3).toList();

/// 1.93.0 — „Weg planen“ / „Migration planen“ nur für Container, deren Planung ohne Change endete oder eine neue Hauptversion braucht
bool migrationMoeglich(Map<String, dynamic>? komponente, Map<String, dynamic>? p) =>
  komponente?['art'] == 'container' && (p?['art'] == 'ohne_change' || p?['art'] == 'nur_hauptversion');
String epssText(num? epss, num? perzentil) => 'EPSS ${prozent(epss)}${perzentil == null ? '' : ' · Perzentil ${(perzentil * 100).round()}'}';

class SicherheitAnsicht extends StatefulWidget {
  const SicherheitAnsicht({super.key, required this.json, this.aufAnzahl});
  final JsonAbruf json;
  /// Komponenten mit Handlungsbedarf (für den Zähler in der Symbolleiste)
  final void Function(int)? aufAnzahl;
  @override
  State<SicherheitAnsicht> createState() => _SicherheitAnsichtState();
}

class _SicherheitAnsichtState extends State<SicherheitAnsicht> {
  Map<String, dynamic>? u;
  String? fehler;
  bool alle = false;
  String? laufText;

  @override
  void initState() { super.initState(); _laden(); }

  Future<void> _pruefen() async {
    setState(() => laufText = '…');
    try {
      final r = await widget.json('/api/geraete/sicherheit/pruefen', methode: 'POST', koerper: <String, dynamic>{});
      if (mounted) setState(() => laufText = '${r['text'] ?? 'gestartet'}');
    } catch (e) { if (mounted) setState(() => laufText = 'Nicht gestartet: $e'); }
  }

  Future<void> _laden() async {
    try {
      final r = await widget.json('/api/geraete/sicherheit');
      if (!mounted) return;
      setState(() { u = r; fehler = null; });
      final hb = (r['handlungsbedarf'] as Map<String, dynamic>?) ?? {};
      widget.aufAnzahl?.call(((hb['kritisch'] as num?) ?? 0).toInt() + ((hb['hoch'] as num?) ?? 0).toInt());
    } catch (e) { if (mounted) setState(() => fehler = '$e'); }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    if (u == null && fehler == null) return const Center(child: CircularProgressIndicator());
    final dim = t.colorScheme.onSurfaceVariant;
    final zeilen = ((u?['zeilen'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>();
    final sichtbar = alle ? zeilen : zeilen.where((z) => z['handlungsbedarf'] == true).toList();
    final hb = (u?['handlungsbedarf'] as Map<String, dynamic>?) ?? {};
    final offen = (u?['offen'] as Map<String, dynamic>?) ?? {};
    final ampel = '${u?['ampel'] ?? 'gruen'}';
    final ampelFarbe = ampel == 'rot' ? t.colorScheme.error : ampel == 'gelb' ? Colors.orange.shade700 : Colors.green.shade600;
    return RefreshIndicator(onRefresh: _laden, child: ListView(padding: const EdgeInsets.fromLTRB(12, 12, 12, 24), children: [
      if (fehler != null) Text('Sicherheit: $fehler', style: TextStyle(color: t.colorScheme.error)),
      if (u != null) Card(elevation: 0, color: t.colorScheme.surfaceContainerLow, margin: const EdgeInsets.only(bottom: 12),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: BorderSide(color: t.colorScheme.outlineVariant.withValues(alpha: 0.6))),
        child: Padding(padding: const EdgeInsets.all(14), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.shield, color: ampelFarbe, key: const Key('sicherheit-ampel')),
            const SizedBox(width: 8),
            Expanded(child: Text(ampel == 'rot' ? 'Kritischer Handlungsbedarf' : ampel == 'gelb' ? 'Handlungsbedarf (hoch)' : 'Kein Handlungsbedarf', style: t.textTheme.titleSmall)),
            // 1.89.1 — Lauf sofort anstoßen (sonst täglich 06:00 und nach jeder Bestandsaufnahme)
            TextButton.icon(key: const Key('sicherheit-pruefen'), onPressed: _pruefen, icon: const Icon(Icons.play_arrow, size: 18), label: const Text('Jetzt prüfen')),
          ]),
          if (laufText != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(laufText!, key: const Key('sicherheit-lauftext'), style: t.textTheme.labelSmall?.copyWith(color: dim))),
          const SizedBox(height: 10),
          Wrap(spacing: 18, runSpacing: 8, children: [
            _zahl(t, '${hb['kritisch'] ?? 0}', 'kritisch zu tun'),
            _zahl(t, '${hb['hoch'] ?? 0}', 'hoch zu tun'),
            _zahl(t, '${u!['ueberfaellig'] ?? 0}', 'Frist überschritten'),
            for (final s in stufen) _zahl(t, '${offen[s] ?? 0}', 'offen $s'),
          ]),
          const SizedBox(height: 8),
          Text('Letzter Lauf ${zeitKurz(u!['stand'] as String?)} · ${u!['komponenten']} Komponenten · ${u!['nichtGeprueft']} mit Prüflücken', style: t.textTheme.labelSmall?.copyWith(color: dim)),
          if (u!['verlauf'] is Map<String, dynamic>) _verlauf(t, u!['verlauf'] as Map<String, dynamic>),
        ]))),
      SegmentedButton<bool>(segments: [
        ButtonSegment(value: false, label: Text('Handlungsbedarf (${zeilen.where((z) => z['handlungsbedarf'] == true).length})')),
        ButtonSegment(value: true, label: Text('Alle (${zeilen.length})')),
      ], selected: {alle}, onSelectionChanged: (s) => setState(() => alle = s.first)),
      const SizedBox(height: 8),
      if (u != null && sichtbar.isEmpty) Padding(padding: const EdgeInsets.all(16), child: Text('Nichts zu tun.', style: TextStyle(color: dim))),
      for (final z in sichtbar) _zeile(t, z),
    ]));
  }

  Widget _zeile(ThemeData t, Map<String, dynamic> z) {
    final dim = t.colorScheme.onSurfaceVariant;
    final n = (z['zaehler'] as Map<String, dynamic>?) ?? {};
    final id = z['id'] as String?;
    final change = z['change'] as Map<String, dynamic>?;
    final teile = <String>[
      '${z['host']}',
      if (z['anwendung'] != null) '${z['anwendung']} ${z['version'] ?? ''}${z['ziel'] != null ? ' → ${z['ziel']}' : ''}',
      '${n['kritisch'] ?? 0}/${n['hoch'] ?? 0}/${n['mittel'] ?? 0} k/h/m',
      if (z['cvss'] != null) 'CVSS ${z['cvss']}',
      if (z['kev'] == true) 'KEV',
      if (z['erreichbar'] == true) 'von außen erreichbar',
    ];
    return ListTile(
      key: Key('sicherheit-${z['schluessel']}'),
      dense: true,
      leading: Icon(Icons.circle, size: 12, color: stufeFarbe(t, z['hoechste'] as String?)),
      title: Text('${z['name']}'),
      subtitle: Text([
        teile.join(' · '),
        '${z['status'] == 'akzeptiert' && z['akzeptiertBis'] != null ? 'akzeptiert bis ${datumKurz(z['akzeptiertBis'] as String?)}' : z['status']}${change != null ? ' (${'${change['id']}'.substring(0, 8)} · ${change['status']})' : ''}${z['frist'] != null ? ' · Frist ${zeitKurz(z['frist'] as String?)}' : ''}',
      ].join('\n'), style: t.textTheme.bodySmall?.copyWith(color: z['ueberfaellig'] == true ? t.colorScheme.error : dim)),
      isThreeLine: true,
      onTap: id == null ? null : () async { await Navigator.of(context).push(MaterialPageRoute(builder: (_) => SicherheitDetail(json: widget.json, id: id, titel: '${z['host']} / ${z['name']}', art: '${z['art']}'))); _laden(); },
    );
  }

  /// 1.90.0 — offene Treffer je Stufe über die Zeit (Linien) und mittlere Zeit bis behoben
  Widget _verlauf(ThemeData t, Map<String, dynamic> v) {
    final tage = ((v['tage'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>();
    final beh = ((v['behebung'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>();
    final dim = t.colorScheme.onSurfaceVariant;
    final farben = {'kritisch': stufeFarbe(t, 'kritisch'), 'hoch': stufeFarbe(t, 'hoch'), 'mittel': stufeFarbe(t, 'mittel')};
    return Padding(padding: const EdgeInsets.only(top: 10), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (tage.length >= 2) SizedBox(height: 70, width: double.infinity, child: CustomPaint(key: const Key('sicherheit-verlauf'), painter: _VerlaufMaler(tage, farben, t.colorScheme.outlineVariant))),
      if (tage.length >= 2) Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Text('${tage.first['datum']}', style: t.textTheme.labelSmall?.copyWith(color: dim)),
        Text(farben.keys.map((k) => '$k ${tage.last[k]}').join(' · '), style: t.textTheme.labelSmall?.copyWith(color: dim)),
        Text('${tage.last['datum']}', style: t.textTheme.labelSmall?.copyWith(color: dim)),
      ]),
      Text('Mittlere Zeit bis behoben (${v['zeitraumTage']} Tage): ${beh.map((b) => '${b['stufe']} ${b['mittelTage'] != null ? '${b['mittelTage']} Tage (${b['anzahl']})' : '—'}').join(' · ')}',
        key: const Key('sicherheit-behebung'), style: t.textTheme.labelSmall?.copyWith(color: dim)),
    ]));
  }

  Widget _zahl(ThemeData t, String wert, String text) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
    Text(wert, style: t.textTheme.titleLarge), Text(text, style: t.textTheme.labelSmall?.copyWith(color: t.colorScheme.onSurfaceVariant)),
  ]);
}

class _VerlaufMaler extends CustomPainter {
  _VerlaufMaler(this.tage, this.farben, this.achse);
  final List<Map<String, dynamic>> tage;
  final Map<String, Color> farben;
  final Color achse;
  @override
  void paint(Canvas c, Size g) {
    final n = tage.length;
    var max = 1;
    for (final x in tage) { for (final k in farben.keys) { final w = (x[k] as num?)?.toInt() ?? 0; if (w > max) max = w; } }
    c.drawLine(Offset(0, g.height - 0.5), Offset(g.width, g.height - 0.5), Paint()..color = achse);
    for (final e in farben.entries) {
      final p = Path();
      for (var i = 0; i < n; i++) {
        final x = n <= 1 ? g.width / 2 : i / (n - 1) * g.width;
        final y = g.height - ((tage[i][e.key] as num?)?.toDouble() ?? 0) / max * (g.height - 4);
        if (i == 0) { p.moveTo(x, y); } else { p.lineTo(x, y); }
      }
      c.drawPath(p, Paint()..color = e.value..style = PaintingStyle.stroke..strokeWidth = 1.5);
    }
  }
  @override
  bool shouldRepaint(covariant _VerlaufMaler alt) => alt.tage != tage;
}

/// ISO-Zeit → TT.MM.JJJJ, Datumsteil wie gespeichert (UTC): „bis“ ist das Tagesende in UTC, lokal wäre 31.12. sonst der 01.01.
String datumKurz(String? iso) { final d = iso == null ? null : DateTime.tryParse(iso); return d == null ? '—' : '${d.day.toString().padLeft(2, '0')}.${d.month.toString().padLeft(2, '0')}.${d.year}'; }

class SicherheitDetail extends StatefulWidget {
  const SicherheitDetail({super.key, required this.json, required this.id, required this.titel, this.art = 'container'});
  final JsonAbruf json;
  final String id, titel;
  /// 1.90.0 — Art der Komponente (container/host); seit 1.92.0 „Change vorschlagen“ für beide
  final String art;
  @override
  State<SicherheitDetail> createState() => _SicherheitDetailState();
}

class _SicherheitDetailState extends State<SicherheitDetail> {
  Map<String, dynamic>? d;
  String? fehler;
  bool nurHandlung = false;
  String? antwort;

  @override
  void initState() { super.initState(); _laden(); }

  void _laden() => widget.json('/api/geraete/sicherheit/${Uri.encodeComponent(widget.id)}').then((r) { if (mounted) setState(() => d = r); }, onError: (e) { if (mounted) setState(() => fehler = '$e'); });

  Future<void> _aktion(Map<String, dynamic> koerper) async {
    setState(() => antwort = '…');
    try {
      final r = await widget.json('/api/geraete/sicherheit/${Uri.encodeComponent(widget.id)}', methode: 'POST', koerper: koerper);
      if (!mounted) return;
      setState(() => antwort = '${r['text'] ?? 'erledigt'}');
      if (koerper['aktion'] == 'akzeptieren' || koerper['aktion'] == 'aufheben') _laden();
    } catch (e) { if (mounted) setState(() => antwort = 'Nicht ausgeführt: $e'); }
  }

  /// 1.90.0 — Spec §3.6: „Change vorschlagen“ mit Bestätigung
  Future<void> _vorschlagen() async {
    final ja = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Change vorschlagen?'),
      content: const Text('Alfred prüft per Trivy, ob ein neueres Image die Lücken mit Handlungsbedarf behebt, und plant dann einen Change im Infrastruktur-Faden. Ausgeführt wird nichts — die Freigabe bleibt bei dir. Das Ergebnis meldet Alfred im Chat.'),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Abbrechen')), FilledButton(key: const Key('vorschlagen-ja'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Ja, Change planen'))],
    ));
    if (ja == true) await _aktion({'aktion': 'change_vorschlagen'});
  }

  /// 1.93.0 — v1994: einen genannten Weg bzw. die Migration beauftragen, mit Bestätigung
  Future<void> _beauftragen(String titel, String text, Map<String, dynamic> koerper) async {
    final ja = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: Text(titel),
      content: Text('$text\n\nAusgeführt wird nichts — Alfred plant einen Change im Infrastruktur-Faden, die Freigabe bleibt bei dir.'),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Abbrechen')), FilledButton(key: const Key('beauftragen-ja'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Ja, planen'))],
    ));
    if (ja == true) await _aktion(koerper);
  }

  /// 1.90.0 — Spec §3.6: „akzeptieren“ mit Ablauf und Grund, mit Bestätigung
  Future<void> _akzeptieren() async {
    var bis = DateTime.now().add(const Duration(days: 30));
    final grund = TextEditingController();
    final ja = await showDialog<bool>(context: context, builder: (ctx) => StatefulBuilder(builder: (ctx, neu) => AlertDialog(
      title: const Text('Akzeptieren bis …'),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Alle ${d?['gesamt'] ?? ''} offenen Treffer gelten bis zum Datum nicht als Handlungsbedarf (keine Befunde, keine Change-Planung). Aktiv ausgenutzte (KEV) bleiben Handlungsbedarf, neue Treffer zeigen sich wieder.'),
        const SizedBox(height: 8),
        TextButton.icon(key: const Key('akzeptieren-datum'), icon: const Icon(Icons.event), label: Text('bis ${datumKurz(bis.toIso8601String())}'), onPressed: () async {
          final x = await showDatePicker(context: ctx, initialDate: bis, firstDate: DateTime.now().add(const Duration(days: 1)), lastDate: DateTime.now().add(const Duration(days: 365)));
          if (x != null) neu(() => bis = x);
        }),
        TextField(key: const Key('akzeptieren-grund'), controller: grund, maxLength: 300, decoration: const InputDecoration(labelText: 'Grund', hintText: 'z. B. nur intern, kein Fix verfügbar'), onChanged: (_) => neu(() {})),
      ]),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Abbrechen')),
        FilledButton(key: const Key('akzeptieren-ja'), onPressed: grund.text.trim().length < 3 ? null : () => Navigator.pop(ctx, true), child: const Text('Ja, akzeptieren'))],
    )));
    if (ja == true) {
      final tag = '${bis.year}-${bis.month.toString().padLeft(2, '0')}-${bis.day.toString().padLeft(2, '0')}';
      await _aktion({'aktion': 'akzeptieren', 'bis': tag, 'grund': grund.text.trim()});
    }
    // kein dispose(): der Dialog nutzt den Controller noch während der Ausblend-Animation (Test 1.90.0)
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    final dim = t.colorScheme.onSurfaceVariant;
    final k = d?['komponente'] as Map<String, dynamic>?;
    final tr = ((d?['treffer'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>().where((x) => !nurHandlung || x['handlungsbedarf'] == true).toList();
    final ng = ((k?['nichtGeprueft'] as List<dynamic>?) ?? []).cast<String>();
    final angenommen = ((d?['treffer'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>().map((x) => x['akzeptiertBis'] as String?)
      .whereType<String>().where((b) => (DateTime.tryParse(b)?.isAfter(DateTime.now())) ?? false).toList()..sort();
    return Scaffold(
      appBar: AppBar(title: Text(widget.titel)),
      body: fehler != null ? Center(child: Text(fehler!, style: TextStyle(color: t.colorScheme.error))) : d == null ? const Center(child: CircularProgressIndicator()) : ListView(padding: const EdgeInsets.all(12), children: [
        Text([
          if (k?['anwendung'] != null) '${k!['anwendung']} ${k['version'] ?? ''}',
          if (k?['image'] != null) '${k!['image']}',
          k?['erreichbar'] == true ? 'von außen erreichbar' : 'nicht von außen erreichbar',
          'geprüft ${zeitKurz(k?['zuletzt'] as String?)}',
        ].join(' · '), style: t.textTheme.bodySmall?.copyWith(color: dim)),
        for (final n in ng) Text('• $n', style: t.textTheme.bodySmall?.copyWith(color: Colors.orange.shade700)),
        if (d!['planung'] is Map) Text(planungText(d!['planung'] as Map<String, dynamic>), key: const Key('sicherheit-planung'), style: t.textTheme.bodySmall),
        if (d!['planung'] is Map && migrationMoeglich(k, d!['planung'] as Map<String, dynamic>)) ...[
          for (final (i, w) in planungWege(d!['planung'] as Map<String, dynamic>).indexed)
            TextButton(key: Key('sicherheit-weg-$i'), style: TextButton.styleFrom(alignment: Alignment.centerLeft),
              onPressed: () => _beauftragen('Weg ${i + 1} planen?', w, {'aktion': 'weg_planen', 'weg': i}), child: Text('Weg ${i + 1} planen: $w')),
          TextButton.icon(key: const Key('sicherheit-migration'), icon: const Icon(Icons.upgrade, size: 18), label: const Text('Migration planen'),
            onPressed: () => _beauftragen('Migration planen?', 'Alfred plant den Versions- bzw. Migrationssprung vollständig: Release Notes und Upgrade-Pfad, Dump und Snapshot, Kompatibilität, Abnahme mit Daten-Check, Rückweg.', {'aktion': 'migration_planen'})),
        ],
        Wrap(spacing: 8, children: [
          TextButton.icon(key: const Key('sicherheit-vorschlagen'), onPressed: _vorschlagen, icon: const Icon(Icons.auto_fix_high, size: 18), label: const Text('Change vorschlagen')),
          TextButton.icon(key: const Key('sicherheit-akzeptieren'), onPressed: _akzeptieren, icon: const Icon(Icons.event_available, size: 18), label: const Text('Akzeptieren bis …')),
          if (angenommen.isNotEmpty) TextButton(key: const Key('sicherheit-aufheben'), onPressed: () => _aktion({'aktion': 'aufheben'}), child: Text('Annahme aufheben (${angenommen.length} bis ${datumKurz(angenommen.first)})')),
        ]),
        if (antwort != null) Text(antwort!, key: const Key('sicherheit-antwort'), style: t.textTheme.bodySmall?.copyWith(color: dim)),
        SwitchListTile(dense: true, contentPadding: EdgeInsets.zero, value: nurHandlung, onChanged: (v) => setState(() => nurHandlung = v),
          title: Text('Nur mit Handlungsbedarf · ${d!['gesamt']} offen${d!['gekuerzt'] == true ? ', die dringendsten ${(d!['treffer'] as List).length} gezeigt' : ''}')),
        for (final x in tr) Card(elevation: 0, margin: const EdgeInsets.only(bottom: 6), color: t.colorScheme.surfaceContainerLow, child: Padding(padding: const EdgeInsets.all(10), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.circle, size: 10, color: stufeFarbe(t, x['stufe'] as String?)),
            const SizedBox(width: 6),
            Expanded(child: InkWell(onTap: '${x['link']}'.isEmpty ? null : () => oeffneLink('${x['link']}'), child: Text('${x['id']}', style: t.textTheme.titleSmall?.copyWith(color: '${x['link']}'.isEmpty ? null : t.colorScheme.primary)))),
            Text('${x['stufe']}${x['handlungsbedarf'] == true ? ' · zu tun' : ''}', style: t.textTheme.labelSmall?.copyWith(color: stufeFarbe(t, x['stufe'] as String?))),
          ]),
          if ('${x['titel']}'.isNotEmpty) Text('${x['titel']}', style: t.textTheme.bodySmall),
          Text([
            '${x['paket']} ${x['installiert']} → ${x['behoben'] ?? 'kein Fix'}${x['basis'] == true ? ' (Basis-Image)' : ''}',
            if (x['cvss'] != null) 'CVSS ${x['cvss']}',
            epssText(x['epss'] as num?, x['epssPerzentil'] as num?),
            if (x['kev'] != null) 'KEV ${x['kev']}',
            if (x['frist'] != null) 'Frist ${zeitKurz(x['frist'] as String?)}',
            if (x['akzeptiertBis'] != null) 'akzeptiert bis ${datumKurz(x['akzeptiertBis'] as String?)}',
          ].join(' · '), style: t.textTheme.labelSmall?.copyWith(color: dim)),
        ]))),
      ]),
    );
  }
}
