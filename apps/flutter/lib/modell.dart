import 'dart:typed_data';
/// Phase 4 — Datenmodell der Desktop-App (Spec docs/specs/2026-10-07-flutter-app-phase4.md, Meilenstein 1).
/// Dieselben Begriffe wie in der Terminal-Sitzung: Verlauf, Bestätigungen, Satellitenstatus.
enum Art { du, alfred, satellit, bestaetigung, hinweis, fehler }

/// 1.1.0 — Bereiche der Oberfläche (Symbolleiste links).
enum Ansicht { chat, eingang, kacheln, vorgaenge, hinweise, aufgaben, gedaechtnis, befunde, projekte, beobachter, suche, anhaenge, kosten, notizen, wissen, changes, sicherheit, einstellungen } // 1.5.0 suche, anhaenge; 1.9.0 aufgaben, gedaechtnis; 1.12.0 befunde; 1.15.0 projekte; 1.71.0 kosten, notizen, wissen

class Eintrag {
  Eintrag(this.art, this.text, {DateTime? zeit, List<Anhang>? anhaenge, this.lokaleDateien = const []}) : zeit = zeit ?? DateTime.now(), anhaenge = anhaenge ?? [];
  final Art art;
  String text;
  final DateTime zeit;
  /// 1.0.5 — Bilder und Dateien, die mit der Antwort kommen (Kamerafoto, Bildschirmfoto, geholte Datei).
  final List<Anhang> anhaenge;
  /// 1.46.0 — gerade gesendete eigene Dateien (Pfade), als Vorschau über der Blase bis zum Neuladen des Verlaufs.
  final List<String> lokaleDateien;
  /// 1.2.8 — lange eigene Nachricht vom Benutzer aufgeklappt (Einklappen in main.dart `_eingeklappt`).
  bool aufgeklappt = false;
  /// 1.5.0 — Treffer der Suche (Fundstelle hervorgehoben).
  bool fund = false;
}

class Anhang {
  Anhang({required this.name, required this.mime, required this.bytes});
  final String name;
  final String mime;
  final List<int> bytes;
  bool get istBild => mime.startsWith('image/');
  /// 1.5.0 — Sprachnachricht (v1350: kommt jetzt auch ohne offenen Antwortstrom an die App).
  bool get istTon => mime.startsWith('audio/');
  /// 1.4.2 — einmal umgewandelt und wiederverwendet: eine neue Kopie je Zeichnen war für Flutter jedes Mal ein neues Bild
  /// (neu dekodiert) → das Foto flackerte, während beim Mitschreiben mehrmals pro Sekunde neu gezeichnet wurde.
  late final Uint8List daten = bytes is Uint8List ? bytes as Uint8List : Uint8List.fromList(bytes);
}

class Bestaetigung {
  Bestaetigung({required this.id, required this.text, this.quelle, this.seit});
  final String id;
  final String text;
  final String? quelle;
  final DateTime? seit;
}

class SatellitStatus {
  SatellitStatus({required this.name, required this.version, required this.verbunden, this.serverVersion, this.aktionenLaufend = 0});
  final String name;
  final String version;
  final bool verbunden;
  final String? serverVersion;
  final int aktionenLaufend;
}

class Konfig {
  Konfig({required this.server, required this.geraetId, required this.token, required this.name, required this.insecure, this.aktivierungswort = 'Alfred', this.schluessel = const []});
  final String server;
  final String geraetId;
  final String token;
  final String name;
  final bool insecure;
  /// Meilenstein 4 — Wort, mit dem eine Äußerung an Alfred beginnt (GeraetKonfig.aktivierungswort, v1309).
  final String aktivierungswort;
  /// Phase 5 H1 — gemerkte Schlüssel-Fingerabdrücke (SPKI, SHA-256) des Servers; gesetzt = Pinning statt `insecure` (tls.dart)
  final List<String> schluessel;
}

/// 1.2.8 — Anfang einer langen Nachricht für die eingeklappte Darstellung: höchstens 8 Zeilen oder 500 Zeichen.
String gekuerzt(String text) {
  final zeilen = text.split('\n');
  var t = zeilen.take(8).join('\n');
  if (t.length > 500) t = t.substring(0, 500);
  return '$t …';
}
