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
        '${z['status']}${change != null ? ' (${'${change['id']}'.substring(0, 8)} · ${change['status']})' : ''}${z['frist'] != null ? ' · Frist ${zeitKurz(z['frist'] as String?)}' : ''}',
      ].join('\n'), style: t.textTheme.bodySmall?.copyWith(color: z['ueberfaellig'] == true ? t.colorScheme.error : dim)),
      isThreeLine: true,
      onTap: id == null ? null : () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => SicherheitDetail(json: widget.json, id: id, titel: '${z['host']} / ${z['name']}'))),
    );
  }

  Widget _zahl(ThemeData t, String wert, String text) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
    Text(wert, style: t.textTheme.titleLarge), Text(text, style: t.textTheme.labelSmall?.copyWith(color: t.colorScheme.onSurfaceVariant)),
  ]);
}

class SicherheitDetail extends StatefulWidget {
  const SicherheitDetail({super.key, required this.json, required this.id, required this.titel});
  final JsonAbruf json;
  final String id, titel;
  @override
  State<SicherheitDetail> createState() => _SicherheitDetailState();
}

class _SicherheitDetailState extends State<SicherheitDetail> {
  Map<String, dynamic>? d;
  String? fehler;
  bool nurHandlung = false;

  @override
  void initState() {
    super.initState();
    widget.json('/api/geraete/sicherheit/${Uri.encodeComponent(widget.id)}').then((r) { if (mounted) setState(() => d = r); }, onError: (e) { if (mounted) setState(() => fehler = '$e'); });
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    final dim = t.colorScheme.onSurfaceVariant;
    final k = d?['komponente'] as Map<String, dynamic>?;
    final tr = ((d?['treffer'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>().where((x) => !nurHandlung || x['handlungsbedarf'] == true).toList();
    final ng = ((k?['nichtGeprueft'] as List<dynamic>?) ?? []).cast<String>();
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
            'EPSS ${prozent(x['epss'] as num?)}',
            if (x['kev'] != null) 'KEV ${x['kev']}',
            if (x['frist'] != null) 'Frist ${zeitKurz(x['frist'] as String?)}',
          ].join(' · '), style: t.textTheme.labelSmall?.copyWith(color: dim)),
        ]))),
      ]),
    );
  }
}
