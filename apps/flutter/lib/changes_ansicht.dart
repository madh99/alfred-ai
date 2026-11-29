/// 1.75.0 (Owner 22.10.: „eigene Changes-Ansicht in der App“ — vorher nur der Chat und die Web-Seite Vorhaben im Browser).
/// Alle Infrastruktur-Changes mit Laufstand, gruppiert: läuft gerade · braucht dich (angehalten) · wartet auf Freigabe ·
/// freigegeben · in Planung · abgeschlossen (7 Tage). Daten: /api/geraete/changes (dieselbe Liste wie die Web-Seite Vorhaben).
/// Die Knöpfe füllen nur die Chat-Eingabe vor („Change … Schritt wiederholen“) — gesendet wird erst vom Owner.
library;

import 'dart:async';

import 'package:flutter/material.dart';

import 'aufgaben.dart' show JsonAbruf;
import 'markdown.dart' show AlfredText;

const _erledigt = {'completed', 'rolled_back', 'failed', 'cancelled'};

/// Alle Changes flach, je Change mit dem Titel seines Vorhabens.
List<Map<String, dynamic>> changesFlach(Map<String, dynamic> j) => [
  for (final v in ((j['vorhaben'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>())
    for (final c in ((v['changes'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>()) {...c, 'vorhabenTitel': v['titel']},
  for (final c in ((j['ohneVorhaben'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>()) c,
];

DateTime? _zeit(Map<String, dynamic> c) => DateTime.tryParse('${(c['lauf'] as Map?)?['ende'] ?? (c['lauf'] as Map?)?['start'] ?? c['erstellt'] ?? ''}');

typedef ChangeGruppen = ({List<Map<String, dynamic>> laeuft, List<Map<String, dynamic>> brauchtDich, List<Map<String, dynamic>> freigabe, List<Map<String, dynamic>> freigegeben, List<Map<String, dynamic>> planung, List<Map<String, dynamic>> erledigt});

/// Gruppen nach Status und Laufphase; Abgeschlossene nur der letzten 7 Tage, neueste zuerst.
ChangeGruppen changeGruppen(List<Map<String, dynamic>> alle, DateTime jetzt) {
  final g = (laeuft: <Map<String, dynamic>>[], brauchtDich: <Map<String, dynamic>>[], freigabe: <Map<String, dynamic>>[], freigegeben: <Map<String, dynamic>>[], planung: <Map<String, dynamic>>[], erledigt: <Map<String, dynamic>>[]);
  for (final c in alle) {
    final status = '${c['status']}', phase = '${c['phase'] ?? ''}';
    if (_erledigt.contains(status)) {
      final z = _zeit(c);
      if (z == null || jetzt.difference(z).inDays < 7) g.erledigt.add(c);
    } else if (phase == 'angehalten' || phase == 'wartet_owner') {
      g.brauchtDich.add(c);
    } else if (phase == 'laeuft' || phase == 'rueckweg' || status == 'in_progress') {
      g.laeuft.add(c);
    } else if (status == 'submitted') {
      g.freigabe.add(c);
    } else if (status == 'approved' || status == 'scheduled') {
      g.freigegeben.add(c);
    } else {
      g.planung.add(c);
    }
  }
  g.erledigt.sort((a, b) => (_zeit(b) ?? DateTime(0)).compareTo(_zeit(a) ?? DateTime(0)));
  return g;
}

/// 1.76.0 (Owner 24.10.: „hab in der app nichts anzunehmen?“) — Vorhaben, deren vorgeschlagene Architektur auf den Owner wartet.
List<Map<String, dynamic>> architekturWartet(Map<String, dynamic> j) => [
  for (final v in ((j['vorhaben'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>())
    if ('${v['status']}' == 'architektur_vorgeschlagen') v,
];

/// Zähler in der Navigation: was gerade läuft, angehalten ist, auf die Freigabe wartet oder als Architektur angenommen werden will.
int changesZahl(Map<String, dynamic> j, DateTime jetzt) {
  final g = changeGruppen(changesFlach(j), jetzt);
  return g.laeuft.length + g.brauchtDich.length + g.freigabe.length + architekturWartet(j).length;
}

/// Vorbefüllte Chat-Sätze der Architektur-Karte (der Owner schickt sie selbst ab — sein Wortlaut ist der Nachweis).
({String annehmen, String ueberarbeiten, String nachfragen}) architekturSaetze(Map<String, dynamic> v) {
  final id = '${v['id']}', kurz = id.length > 8 ? id.substring(0, 8) : id;
  final n = v['architekturVersion'] ?? '?';
  return (annehmen: 'Vorhaben $kurz: Architektur Version $n annehmen', ueberarbeiten: 'Vorhaben $kurz: Architektur Version $n überarbeiten — ', nachfragen: 'Vorhaben $kurz, Architektur Version $n: ');
}

/// 1.77.0 (Owner 25.10.: „man kann sich NICHT ansehen was man annimmt“) — Überschrift des Vergleichs aus `/api/geraete/vorhaben/<id>`.
String fassungVergleichTitel(Map<String, dynamic> j) {
  final b = (j['basis'] as Map?)?.cast<String, dynamic>();
  if (b == null) return 'Erste Fassung — nichts zum Vergleichen';
  return b['angenommen'] == true ? 'Neu gegenüber Fassung ${b['version']} (von dir angenommen)' : 'Neu gegenüber Fassung ${b['version']}';
}

/// 1.84.0 — gibt es zu einem Change, der auf die Freigabe wartet, eine offene Freigabe-Frage? Ältere Server liefern das Feld nicht
/// (dann wie bisher „Zur Freigabe“).
bool freigabeAngefragt(Map<String, dynamic> c) => c['freigabeOffen'] != false;

/// 1.88.0 — Owner 28.11. („ich kann weder im web noch in der app etwas freigeben“): kann der Owner den Change hier direkt freigeben?
/// Der Server liefert das (ab v1979) für submitted und für korrigierte, angehaltene Changes — mit dem Fingerabdruck des Plans.
bool freigabeMoeglich(Map<String, dynamic> c) => c['freigabeMoeglich'] == true && '${c['fingerabdruck'] ?? ''}'.isNotEmpty;

/// korrigierter, angehaltener Change, dessen neuer Plan noch nicht freigegeben ist
bool korrigiertWartet(Map<String, dynamic> c) => freigabeMoeglich(c) && '${c['status']}' == 'in_progress';

/// Kurztext zum Status (deutsch), mit Phase für laufende/angehaltene Changes.
String changeStatusText(Map<String, dynamic> c) {
  final phase = '${c['phase'] ?? ''}';
  if (phase == 'rueckweg') return 'Rückweg läuft';
  if (phase == 'angehalten') return korrigiertWartet(c) ? 'korrigiert, wartet auf Freigabe' : 'angehalten';
  if (phase == 'wartet_owner') return 'wartet auf dich';
  return switch ('${c['status']}') {
    'draft' => 'in Planung',
    'submitted' => freigabeAngefragt(c) ? 'wartet auf Freigabe' : 'geplant, Freigabe nicht angefragt',
    'approved' || 'scheduled' => 'freigegeben',
    'in_progress' => 'läuft',
    'completed' => 'abgeschlossen',
    'rolled_back' => 'zurückgenommen',
    'failed' => 'fehlgeschlagen',
    'cancelled' => 'abgebrochen',
    final s => s,
  };
}

class ChangesAnsicht extends StatefulWidget {
  const ChangesAnsicht({super.key, required this.json, required this.aufNachfragen, this.aufSenden, this.aufBestaetigungen, this.aufAnzahl, this.jetzt});
  final JsonAbruf json;
  /// füllt die Chat-Eingabe vor (nicht senden)
  final void Function(String text) aufNachfragen;
  /// 1.86.0 — Owner 27.11.: sendet sofort (nach Bestätigung im Dialog); ohne Angabe wie bisher nur vorfüllen
  final void Function(String text)? aufSenden;
  /// öffnet die offenen Bestätigungen (dort steht die Freigabe-Frage)
  final VoidCallback? aufBestaetigungen;
  final void Function(int)? aufAnzahl;
  final DateTime Function()? jetzt;
  @override
  State<ChangesAnsicht> createState() => _ChangesAnsichtState();
}

class _ChangesAnsichtState extends State<ChangesAnsicht> {
  Map<String, dynamic>? daten;
  String? fehler;
  Timer? takt;
  final offen = <String>{};

  /// 1.86.0 — Bestätigen und sofort senden; ohne aufSenden wie bisher nur vorfüllen
  Future<void> _direkt(BuildContext context, String frage, String text, String befehl) async {
    final senden = widget.aufSenden;
    if (senden == null) { widget.aufNachfragen(befehl); return; }
    final ja = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: Text(frage), content: Text(text),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Nein')),
        FilledButton(key: const Key('direkt-ja'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Ja, ausführen')),
      ]));
    if (ja == true) senden(befehl);
  }

  /// 1.88.0 — Freigabe direkt aus der App: Dialog mit Plan (Schritte, Fingerabdruck), dann dieselbe geprüfte Freigabe wie im Web
  Future<void> _freigeben(BuildContext context, Map<String, dynamic> c) async {
    final id = '${c['id']}', kurz = id.length > 8 ? id.substring(0, 8) : id;
    final fp = '${c['fingerabdruck']}';
    final plan = ((c['planSchritte'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>();
    final messenger = ScaffoldMessenger.maybeOf(context);
    final ja = await showDialog<bool>(context: context, builder: (ctx) {
      final t = Theme.of(ctx);
      return AlertDialog(
        title: const Text('Change freigeben?'),
        content: SizedBox(width: 520, child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${c['titel'] ?? ''}', style: t.textTheme.titleSmall),
          Text('$kurz · Plan ${fp.length > 12 ? fp.substring(0, 12) : fp}', style: t.textTheme.bodySmall?.copyWith(color: t.colorScheme.onSurfaceVariant)),
          const SizedBox(height: 8),
          for (final s in plan) Text('${s['nr']}. ${s['titel']}', style: t.textTheme.bodySmall),
          // 1.89.0 (Server v1980) — Stand der Gegenprüfung durch ultra; die App-Freigabe löst selbst keine Prüfung aus
          if (c['gegenpruefung'] is String) ...[
            const SizedBox(height: 8),
            Text('${c['gegenpruefung']}', key: const Key('freigeben-gegenpruefung'), style: t.textTheme.bodySmall?.copyWith(
              color: '${c['gegenpruefung']}'.startsWith('⚠️') ? t.colorScheme.error : t.colorScheme.onSurfaceVariant)),
          ],
          const SizedBox(height: 8),
          Text(korrigiertWartet(c) ? 'Der korrigierte Plan wird freigegeben; der Change macht am Haltepunkt weiter.' : 'Alfred prüft den Plan vor der Freigabe noch einmal und startet ihn danach.', style: t.textTheme.bodySmall),
        ]))),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Nein')),
          FilledButton(key: const Key('freigeben-ja'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Ja, freigeben')),
        ]);
    });
    if (ja != true) return;
    try {
      await widget.json('/api/geraete/changes/$id', methode: 'POST', koerper: {'aktion': 'freigeben', 'fingerabdruck': fp});
      messenger?.showSnackBar(SnackBar(content: Text('Change $kurz freigegeben')));
    } catch (e) {
      messenger?.showSnackBar(SnackBar(content: Text('Freigabe nicht möglich: $e')));
    }
    await _laden();
  }

  DateTime get _jetzt => widget.jetzt?.call() ?? DateTime.now();

  @override
  void initState() { super.initState(); _laden(); }

  @override
  void dispose() { takt?.cancel(); super.dispose(); }

  Future<void> _laden() async {
    try {
      final j = await widget.json('/api/geraete/changes');
      if (!mounted) return;
      setState(() { daten = j; fehler = null; });
      widget.aufAnzahl?.call(changesZahl(j, _jetzt));
      // läuft etwas, alle 5 s nachlesen — sonst alle 30 s
      final g = changeGruppen(changesFlach(j), _jetzt);
      takt?.cancel();
      takt = Timer(Duration(seconds: g.laeuft.isNotEmpty ? 5 : 30), _laden);
    } catch (e) {
      if (mounted) setState(() => fehler = '$e');
      takt?.cancel();
      takt = Timer(const Duration(seconds: 30), _laden);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    if (daten == null && fehler == null) return const Center(child: CircularProgressIndicator());
    final g = changeGruppen(changesFlach(daten ?? const {}), _jetzt);
    Widget gruppe(String titel, List<Map<String, dynamic>> l, {String? leer}) => l.isEmpty && leer == null ? const SizedBox.shrink() : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Padding(padding: const EdgeInsets.fromLTRB(4, 14, 4, 6), child: Text('$titel${l.isEmpty ? '' : ' (${l.length})'}', style: t.textTheme.titleSmall)),
      if (l.isEmpty) Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 4), child: Text(leer!, style: t.textTheme.bodySmall?.copyWith(color: t.colorScheme.onSurfaceVariant))),
      for (final c in l) _karte(t, c),
    ]);
    return RefreshIndicator(onRefresh: _laden, child: ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 24), children: [
      if (fehler != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text('Changes: $fehler', style: TextStyle(color: t.colorScheme.error))),
      if (architekturWartet(daten ?? const {}).isNotEmpty) ...[
        Padding(padding: const EdgeInsets.fromLTRB(4, 14, 4, 6), child: Text('Architektur wartet auf dich (${architekturWartet(daten!).length})', style: t.textTheme.titleSmall)),
        for (final v in architekturWartet(daten!)) _architekturKarte(t, v),
      ],
      gruppe('Läuft gerade', g.laeuft, leer: 'Gerade läuft kein Change.'),
      gruppe('Braucht dich', g.brauchtDich),
      gruppe('Wartet auf Freigabe', g.freigabe),
      gruppe('Freigegeben, startet bald', g.freigegeben),
      gruppe('In Planung', g.planung),
      gruppe('Abgeschlossen (7 Tage)', g.erledigt.take(20).toList()),
    ]));
  }

  Widget _architekturKarte(ThemeData t, Map<String, dynamic> v) {
    final s = architekturSaetze(v);
    final id = '${v['id']}', kurz = id.length > 8 ? id.substring(0, 8) : id;
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: t.colorScheme.primary.withValues(alpha: 0.5))),
      child: Padding(padding: const EdgeInsets.fromLTRB(14, 12, 14, 8), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text('${v['titel']}', style: t.textTheme.titleSmall)),
          Container(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2), decoration: BoxDecoration(color: t.colorScheme.primary.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
            child: Text('Fassung ${v['architekturVersion'] ?? '?'}', style: t.textTheme.labelSmall?.copyWith(color: t.colorScheme.primary))),
        ]),
        const SizedBox(height: 2),
        Text('$kurz · vorgeschlagene Architektur', style: t.textTheme.bodySmall?.copyWith(color: t.colorScheme.onSurfaceVariant)),
        const SizedBox(height: 6),
        Text('Alfred hat eine neue Fassung vorgeschlagen. Erst nach deiner Annahme plant er daraus Changes.', style: t.textTheme.bodySmall),
        const SizedBox(height: 6),
        Wrap(spacing: 6, runSpacing: 4, children: [
          OutlinedButton.icon(onPressed: () => _fassungZeigen(v), icon: const Icon(Icons.article_outlined, size: 18), label: const Text('Fassung ansehen')),
          FilledButton.tonalIcon(onPressed: () => widget.aufNachfragen(s.annehmen), icon: const Icon(Icons.check, size: 18), label: const Text('Annehmen …')),
          TextButton(onPressed: () => widget.aufNachfragen(s.ueberarbeiten), child: const Text('Überarbeiten …')),
          TextButton.icon(onPressed: () => widget.aufNachfragen(s.nachfragen), icon: const Icon(Icons.chat_bubble_outline, size: 18), label: const Text('Nachfragen')),
        ]),
      ])),
    );
  }

  /// 1.77.0 — Fassung mit „Was ist neu“ (Unterschied zur zuletzt angenommenen) und dem ganzen Text; Annehmen direkt von hier.
  Future<void> _fassungZeigen(Map<String, dynamic> v) async {
    final id = '${v['id']}';
    final s = architekturSaetze(v);
    final laden = widget.json('/api/geraete/vorhaben/$id');
    await showDialog<void>(context: context, builder: (ctx) {
      final t = Theme.of(ctx);
      final gross = MediaQuery.of(ctx).size;
      return Dialog(
        insetPadding: const EdgeInsets.all(16),
        child: SizedBox(width: gross.width.clamp(320, 980).toDouble(), height: gross.height * 0.85, child: FutureBuilder<Map<String, dynamic>>(
          future: laden,
          builder: (ctx, snap) {
            if (snap.hasError) return Center(child: Padding(padding: const EdgeInsets.all(16), child: Text('Fassung nicht ladbar: ${snap.error}', style: TextStyle(color: t.colorScheme.error))));
            if (!snap.hasData) return const Center(child: CircularProgressIndicator());
            final j = snap.data!;
            final inhalt = '${(j['fassung'] as Map?)?['inhalt'] ?? 'Kein Dokument zur Fassung gefunden.'}';
            final unterschied = ((j['unterschied'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>();
            return DefaultTabController(length: 2, child: Column(children: [
              Padding(padding: const EdgeInsets.fromLTRB(16, 12, 8, 0), child: Row(children: [
                Expanded(child: Text('${v['titel']} · Fassung ${v['architekturVersion'] ?? '?'}', style: t.textTheme.titleMedium)),
                IconButton(onPressed: () => Navigator.pop(ctx), icon: const Icon(Icons.close), tooltip: 'Schließen'),
              ])),
              const TabBar(tabs: [Tab(text: 'Was ist neu'), Tab(text: 'Ganze Fassung')]),
              Expanded(child: TabBarView(children: [
                ListView(padding: const EdgeInsets.all(16), children: [
                  Text(fassungVergleichTitel(j), style: t.textTheme.bodySmall?.copyWith(color: t.colorScheme.onSurfaceVariant)),
                  const SizedBox(height: 8),
                  if (j['basis'] != null && unterschied.isEmpty) const Text('Keine inhaltlichen Änderungen.'),
                  for (final z in unterschied) _unterschiedZeile(t, z),
                ]),
                SingleChildScrollView(padding: const EdgeInsets.all(16), child: AlfredText(inhalt)),
              ])),
              Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 12), child: Wrap(spacing: 8, runSpacing: 4, alignment: WrapAlignment.end, children: [
                TextButton(onPressed: () { Navigator.pop(ctx); widget.aufNachfragen(s.ueberarbeiten); }, child: const Text('Überarbeiten …')),
                FilledButton.tonalIcon(onPressed: () { Navigator.pop(ctx); widget.aufNachfragen(s.annehmen); }, icon: const Icon(Icons.check, size: 18), label: const Text('Annehmen …')),
              ])),
            ]));
          },
        )),
      );
    });
  }

  Widget _unterschiedZeile(ThemeData t, Map<String, dynamic> z) {
    final art = '${z['art']}', zeile = '${z['zeile']}';
    if (art == 'abschnitt') return Padding(padding: const EdgeInsets.only(top: 10, bottom: 2), child: Text(zeile.replaceFirst(RegExp(r'^#+\s*'), ''), style: t.textTheme.titleSmall));
    final neu = art == 'neu';
    final farbe = neu ? Colors.green : t.colorScheme.error;
    return Container(
      margin: const EdgeInsets.only(bottom: 2),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: farbe.withValues(alpha: 0.10), borderRadius: BorderRadius.circular(4), border: Border(left: BorderSide(color: farbe, width: 3))),
      child: SelectableText('${neu ? '+' : '−'} $zeile', style: t.textTheme.bodySmall?.copyWith(fontFamily: 'monospace', decoration: neu ? null : TextDecoration.lineThrough)),
    );
  }

  Color _farbe(ThemeData t, Map<String, dynamic> c) {
    final s = '${c['status']}', p = '${c['phase'] ?? ''}';
    if (p == 'angehalten' || p == 'wartet_owner' || s == 'failed') return t.colorScheme.error;
    if (s == 'completed') return Colors.green.shade600;
    if (p == 'laeuft' || p == 'rueckweg' || s == 'in_progress') return t.colorScheme.primary;
    return t.colorScheme.onSurfaceVariant;
  }

  Widget _karte(ThemeData t, Map<String, dynamic> c) {
    final id = '${c['id']}', kurz = id.length > 8 ? id.substring(0, 8) : id;
    final lauf = (c['lauf'] as Map?)?.cast<String, dynamic>();
    final schritte = ((lauf?['schrittListe'] as List<dynamic>?) ?? []).cast<Map<String, dynamic>>();
    final anzahl = (c['schritte'] as num?)?.toInt() ?? schritte.length;
    final fertig = (lauf?['fertig'] as num?)?.toInt() ?? 0;
    final status = '${c['status']}', phase = '${c['phase'] ?? ''}';
    final laeuft = phase == 'laeuft' || phase == 'rueckweg' || status == 'in_progress';
    final halt = phase == 'angehalten' || phase == 'wartet_owner';
    final dim = t.colorScheme.onSurfaceVariant;
    final farbe = _farbe(t, c);
    final aufgeklappt = offen.contains(id);
    final unter = [if (c['vorhabenTitel'] != null) '${c['vorhabenTitel']}', kurz, if (c['risiko'] != null) 'Risiko ${c['risiko']}', if ((c['ausfallMinuten'] as num?) != null && (c['ausfallMinuten'] as num) > 0) 'Ausfall ${c['ausfallMinuten']} min'].join(' · ');
    return Card(elevation: 0, color: t.colorScheme.surfaceContainerLow, margin: const EdgeInsets.only(bottom: 10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: halt ? t.colorScheme.error.withValues(alpha: 0.6) : t.colorScheme.outlineVariant.withValues(alpha: 0.6))),
      child: InkWell(borderRadius: BorderRadius.circular(16), onTap: schritte.isEmpty ? null : () => setState(() => aufgeklappt ? offen.remove(id) : offen.add(id)),
        child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(child: Text('${c['titel']}', style: t.textTheme.titleSmall)),
            const SizedBox(width: 8),
            Container(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2), decoration: BoxDecoration(color: farbe.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
              child: Text(changeStatusText(c), style: t.textTheme.labelSmall?.copyWith(color: farbe))),
          ]),
          const SizedBox(height: 2),
          Text(unter, style: t.textTheme.bodySmall?.copyWith(color: dim)),
          if (lauf != null && anzahl > 0) ...[
            const SizedBox(height: 8),
            ClipRRect(borderRadius: BorderRadius.circular(3), child: LinearProgressIndicator(value: anzahl == 0 ? 0 : fertig / anzahl, minHeight: 5, color: farbe)),
            const SizedBox(height: 4),
            Text(laeuft || halt ? 'Schritt ${lauf['schritt'] ?? fertig + 1} von $anzahl${lauf['schrittTitel'] != null ? ': ${lauf['schrittTitel']}' : ''}' : '$fertig von $anzahl Schritten erfolgreich', style: t.textTheme.bodySmall),
          ],
          if (halt && lauf?['grund'] != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text('${lauf!['grund']}', style: t.textTheme.bodySmall?.copyWith(color: t.colorScheme.error))),
          if (aufgeklappt) Padding(padding: const EdgeInsets.only(top: 8), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            for (final s in schritte) Padding(padding: const EdgeInsets.only(bottom: 3), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Icon(s['ok'] == true ? Icons.check_circle : s['ok'] == false ? Icons.cancel : (laeuft && s['nr'] == lauf?['schritt'] ? Icons.play_circle : Icons.radio_button_unchecked), size: 16,
                color: s['ok'] == true ? Colors.green.shade600 : s['ok'] == false ? t.colorScheme.error : dim),
              const SizedBox(width: 6),
              Expanded(child: Text('${s['nr']}. ${s['titel']}', style: t.textTheme.bodySmall)),
            ])),
          ])),
          const SizedBox(height: 6),
          Wrap(spacing: 6, runSpacing: 4, children: [
            if (schritte.isNotEmpty) TextButton.icon(onPressed: () => setState(() => aufgeklappt ? offen.remove(id) : offen.add(id)), icon: Icon(aufgeklappt ? Icons.expand_less : Icons.expand_more, size: 18), label: Text(aufgeklappt ? 'Schritte ausblenden' : 'Schritte')),
            // 1.88.0 — direkt freigeben (auch korrigiert-angehaltene Changes), mit Plan-Dialog
            if (freigabeMoeglich(c)) FilledButton.icon(key: Key('freigeben-$kurz'), onPressed: () => _freigeben(context, c), icon: const Icon(Icons.verified, size: 18), label: const Text('Freigeben …')),
            if (status == 'submitted' && freigabeAngefragt(c) && widget.aufBestaetigungen != null) FilledButton.tonalIcon(onPressed: widget.aufBestaetigungen, icon: const Icon(Icons.verified_outlined, size: 18), label: const Text('Zur Freigabe')),
            // 1.84.0 — Owner 05.11.: „Zur Freigabe“ führte bei nur geplanten Changes in einen leeren Chat
            if (status == 'submitted' && !freigabeAngefragt(c)) FilledButton.tonalIcon(key: Key('freigabe-anfragen-$kurz'), onPressed: () => widget.aufNachfragen('Change $kurz: Freigabe anfragen'), icon: const Icon(Icons.outgoing_mail, size: 18), label: const Text('Freigabe anfragen …')),
            if (halt) ...[
              FilledButton.tonalIcon(onPressed: () => widget.aufNachfragen('Change $kurz Schritt wiederholen'), icon: const Icon(Icons.replay, size: 18), label: const Text('Wiederholen …')),
              // Owner 02.11.: Überspringen gab es nur im Chat — Alfred lässt es nur bei lesenden/prüfenden Schritten zu und sagt sonst, warum nicht
              TextButton(key: Key('ueberspringen-$kurz'), onPressed: () => widget.aufNachfragen('Change $kurz Schritt ${lauf?['schritt'] ?? fertig + 1} überspringen'), child: const Text('Überspringen …')),
              // 1.86.0 — Owner 27.11.: „Rückweg …“ füllte nur die Eingabe, der erste Klick kam nie an → direkt mit Bestätigung
              TextButton(key: Key('rueckweg-$kurz'), onPressed: () => _direkt(context, 'Rückweg ausführen?', 'Change $kurz „${c['titel'] ?? ''}“ wird über seine Rückweg-Schritte zurückgenommen.', 'Change $kurz Rückweg ausführen'), child: const Text('Rückweg')),
              TextButton(key: Key('abbrechen-$kurz'), onPressed: () => _direkt(context, 'Change abbrechen?', 'Change $kurz „${c['titel'] ?? ''}“ wird abgebrochen, ohne Rückweg.', 'Change $kurz abbrechen'), child: const Text('Abbrechen')),
            ],
            // 1.79.0 — Owner 27.10.: Plan ändern lassen (vor der Freigabe oder ab dem Haltepunkt)
            if (status == 'submitted' || status == 'draft' || halt) TextButton.icon(key: Key('aendern-$kurz'), onPressed: () => widget.aufNachfragen(halt ? 'Change $kurz ab Schritt ${lauf?['schritt'] ?? fertig + 1} ändern: ' : 'Change $kurz ändern: '), icon: const Icon(Icons.edit_outlined, size: 18), label: const Text('Ändern lassen …')),
            TextButton.icon(onPressed: () => widget.aufNachfragen('Change $kurz: '), icon: const Icon(Icons.chat_bubble_outline, size: 18), label: const Text('Nachfragen')),
          ]),
        ]))));
  }
}
