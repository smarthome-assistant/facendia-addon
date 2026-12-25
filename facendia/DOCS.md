# Facendia – Add-on für Home Assistant

Facendia verwaltet Einkaufslisten, Aufgaben, Rezepte, Essensplan und Preise deines Haushalts. Du bedienst es über den
Eintrag **Facendia** im Seitenmenü von Home Assistant. Hilfe mit Bildern:
https://reza-tain-smart-solutions.de/facendia/hilfe/

Add-ons heißen in neueren Home-Assistant-Versionen „Apps“. Sie laufen nur, wenn Home Assistant einen Supervisor hat
(Home Assistant OS).

**Handy-App:** Eine Android-App, die mit dem Add-on abgleicht, ist in Vorbereitung und noch nicht öffentlich. Das Add-on
funktioniert ohne sie. Wo diese Anleitung „die App“ nennt, ist sie gemeint.

**Was ins Internet geht:** Das Add-on fragt von sich aus nichts ab. Schaltest du den KI-Zugriff ein (Abschnitt 2),
kann deine KI in Home Assistant freigegebene Daten lesen. Sonst gilt: Nur wenn die App oder ein eigener Aufruf der
Schnittstelle ein Produkt oder einen Preis per Barcode sucht, sendet das Add-on diesen Barcode an Open Food Facts
(`world.openfoodfacts.org`, `prices.openfoodfacts.org`). Diese Daten stehen unter der Open Database License (ODbL),
© Open Food Facts contributors; sie werden von Freiwilligen erfasst und können Fehler enthalten.

## 1. Installation

1. **Einstellungen → Apps (Add-ons) → App installieren**, Menü oben rechts → **Repositories**.
2. `https://github.com/smarthome-assistant/facendia-addon` eintragen und **Hinzufügen**.
3. **Facendia** im neuen Abschnitt öffnen und **Installieren**, danach **Starten**.
4. **In Seitenleiste anzeigen** einschalten.

Für die Weboberfläche reicht das. Einen Token brauchst du erst für die Integration (Abschnitt 4) oder die App.

## 2. Einrichtung

1. Reiter **Konfiguration**: **Nicht verwendete optionale Konfigurationsoptionen einblenden** einschalten, dann
   bei **Token** einen eigenen, langen Zufallswert eintragen
   (mindestens 32 Zeichen, zum Beispiel aus einem Passwort-Manager). Speichern.
2. Add-on **starten**. Im Protokoll steht „Token aus den Add-on-Optionen wird verwendet.“
3. Prüfen: `http://<adresse-von-home-assistant>:8099/api/v1/ping` im Browser zeigt
   `{"name": "facendia", "version": "…", "protocol": 1}`.

Bleibt das Feld **Token** leer, erzeugt der Dienst einen zufälligen Token und speichert ihn in
seinem Datenordner. Dieser Token wird nirgends angezeigt. Der Dienst läuft dann, aber niemand
kann sich anmelden. Trage deshalb einen eigenen Token ein.

Der Token steht in keinem Protokoll. Nach einer Änderung das Add-on neu starten und den neuen
Token in der App und in der Integration eintragen.

### Option „Gesundheitsdaten abgleichen“ (`gesundheitsdaten`)

- **Aus (Vorgabe):** Tagebuch (`diary_entries`), Körperwerte (`body_measurements`), Laborwerte
  (`lab_values`) und Zielwerte (`targets`) bleiben auf dem Handy. Der Dienst lehnt sie mit HTTP 400
  (`table_forbidden`) ab. Waren schon welche gespeichert (Option früher an), gibt er sie weder beim
  Abgleich noch in der Weboberfläche aus; sie bleiben aber in der Datenbank, bis sie über den
  Löschweg (unten) entfernt werden oder das Add-on entfernt wird.
- **An:** Der Dienst nimmt diese Tabellen beim Abgleich an, gibt sie an alle Geräte weiter und
  zeigt sie in der Weboberfläche den unten freigegebenen Benutzern. Damit liegen Gesundheitsdaten
  im Add-on und in jeder Home-Assistant-Sicherung (auch in einer Sicherung in der Cloud). Nur
  einschalten, wenn das gewollt ist.

### Option „Benutzer mit Gesundheitsdaten“ (`gesundheitsdaten_benutzer`)

Nur diese Home-Assistant-Benutzer sehen Gesundheitsdaten in der Oberfläche. Eingetragen wird der
Benutzername (Anmeldename unter **Einstellungen → Personen → Benutzer**, nicht der Anzeigename);
Groß- und Kleinschreibung zählt nicht. Leer (Vorgabe) heißt: in der Oberfläche niemand. Alle
anderen sehen dort Listen, To-dos, Rezepte, Essensplan, Lebensmittel und Preise, aber keine
Gesundheitsdaten. Den Namen des angemeldeten Benutzers reicht der Supervisor bei Ingress mit
(`X-Remote-User-Name`); fehlt er, gilt der Nutzer als nicht berechtigt. Der Abgleich der App über
Port 8099 hängt von dieser Liste nicht ab.

Nach einer Änderung das Add-on neu starten. Die App erkennt die Einstellung an `"health"` in
`GET /api/v1/ping`. Gesundheitswerte stehen in keinem Protokoll des Dienstes.

### Option „Gesundheitsdaten nach Person getrennt“ (`gesundheitsdaten_personen`, seit 0.7.0)

Freiwillig. Leer (Vorgabe) heißt: ein gemeinsamer Bestand wie bisher. Jedes Handy mit
eingeschaltetem Schalter bekommt alle Gesundheitsdaten. Wer im Haushalt seine Daten getrennt
halten will, trägt hier je Person einen Eintrag ein:

```yaml
gesundheitsdaten_personen:
  - name: Anna
    benutzer: "anna, anna-handy"
  - name: Bert
    benutzer: "bert"
    token: "<eigener langer Zufallswert>"
```

- **`name`**: Name der Person (höchstens 50 Zeichen, Groß- und Kleinschreibung zählt nicht).
- **`benutzer`**: Home-Assistant-Anmeldenamen dieser Person, durch Komma getrennt. Ein Benutzer
  gehört zu höchstens einer Person.
- **`token`** (freiwillig): eigener Token für den direkten Zugang über Port 8099, mindestens 16
  Zeichen, für jede Person ein anderer und nicht der Haupt-Token.

Sobald eine Person eingetragen ist, gilt:

- Gesundheitsdaten gehören immer einer Person. Jedes Handy bekommt nur die Daten seiner Person,
  und auch die Zielwerte (z. B. Kalorien je Tag) bestehen je Person.
- **Wer ist wer:** Verbindet sich die App **über Home Assistant** (Adresse von Home Assistant, Token
  eines HA-Benutzers), gilt der angemeldete HA-Benutzer: Die Integration reicht seinen
  Anmeldenamen weiter. Verbindet sie sich **direkt** mit Port 8099, gilt der Token. Der eigene Token
  einer Person führt zu dieser Person. Der Haupt-Token führt zu keiner Person: Damit kommen nur
  Listen, Rezepte usw. an, keine Gesundheitsdaten. In der Weboberfläche gilt der angemeldete
  Benutzer, und er sieht nur die Gesundheitsdaten seiner Person. `gesundheitsdaten_benutzer`
  gilt dann nicht.
- Der Haupt-Token ist der Schlüssel des ganzen Haushalts (Integration, Hauptnutzer). Wer ihn hat,
  kann sich gegenüber dem Dienst als jeder HA-Benutzer ausgeben. Er gehört deshalb nicht auf die
  Handys anderer Personen. Die bekommen einen eigenen HA-Benutzer oder einen eigenen Token.
- **Vorhandene Daten:** Beim Start bekommt die **erste Person der Liste** alle Gesundheitsdaten,
  die noch keiner Person gehören (z. B. aus der Zeit ohne Trennung).
- **Löschen** (App oder Weboberfläche) entfernt nur die Daten der eigenen Person.
- Liste wieder leeren: Es gibt wieder einen gemeinsamen Bestand, der erst einmal leer ist. Die
  Daten der Personen bleiben in der Datenbank, gehen aber nicht mehr hinaus, bis die Personen
  wieder eingetragen sind.

Nach einer Änderung das Add-on neu starten. Fehler in der Liste (doppelter Name, Benutzer bei
zwei Personen, zu kurzer Token) halten das Add-on beim Start mit einer Meldung im Protokoll an.
`GET /api/v1/ping` meldet `"persons"` (Trennung an) und `"person"` (Person des Aufrufers).

### Option „KI-Zugriff“ (`ki_zugriff`, seit 0.12.1)

Ab Werk aus. Damit kann eine KI, die du selbst in Home Assistant eingerichtet hast, deine Aufzeichnungen lesen, wenn du
sie danach fragst. Facendia ruft selbst keine KI auf und wertet nichts aus.

1. Option **KI-Zugriff** einschalten, speichern, Add-on neu starten. Dazu die **Facendia-Integration** ab 0.5.0
   (Abschnitt 4).
2. In Facendia **⋮ → KI-Zugriff** öffnen und die Datenarten antippen, die deine KI lesen darf. Ab Werk ist keine frei.
3. In Home Assistant einen KI-Assistenten einrichten (**Einstellungen → Geräte & Dienste**, zum Beispiel Anthropic,
   OpenAI oder Ollama auf eigener Hardware). In dessen Einstellungen bei **Home Assistant steuern** die Schnittstelle
   **Facendia** auswählen. Tipp: ein eigener Assistent, der nur Facendia bekommt und keine Geräte steuert.
4. Den Assistenten im Chat fragen, zum Beispiel: „Was gab es in den letzten zwei Wochen zum Abendessen?“

**Andere KI-Software:** Richte in Home Assistant die Integration **Model Context Protocol Server** ein und verbinde deine
KI-Software mit `http://<adresse-von-home-assistant>:8123/api/mcp/facendia`. Dort gibt es nur Facendia. Nötig ist ein
Benutzer mit Administratorrechten und dessen langlebiges Zugriffstoken; behandle es wie ein Passwort. Ältere Versionen
von Home Assistant kennen diese Adresse nicht: Wähle dort beim Einrichten nur **Facendia** aus und nimm `/api/mcp`.
Vorsicht in neueren Versionen: `/api/mcp` ohne Zusatz gibt alle Werkzeuge frei, auch zum Steuern von Geräten.

**Skill anpassen:** Der Skill ist die Anleitung für deine KI. Du kannst ihn ändern, zum Beispiel ergänzen, wie viele
Personen mitessen, und jederzeit die Vorgabe wiederherstellen. Freigaben, Skill und gespeicherte Antworten gelten je
Home-Assistant-Benutzer.

**Was die KI lesen kann:** nur freigegebene Datenarten, nur lesend und nur für den angemeldeten Benutzer. Sprachgeräte
und Automationen ohne Benutzer bekommen nichts. Tagebuch, Körper-, Labor- und Zielwerte gibt es nur für Benutzer mit
Gesundheitsdaten. Körperwerte, die deine Handy-App aus Health Connect übernommen hat, sind nur dabei, wenn du sie dort
zusätzlich freigibst; Google beschränkt die Weitergabe solcher Daten stark. Läuft die KI bei einem Anbieter im Internet, gehen gelesene
Daten dorthin, und es gelten dessen Bedingungen.

**Einkäufe** sind die abgehakten Artikel deiner Einkaufslisten und Artikel mit erfasstem Preis. Von jedem Listenartikel ist
nur das letzte Abhaken bekannt. Setzt du ihn wieder auf die Liste oder entfernst ihn, fehlt er dort.

**Antworten** kommen von deiner KI, nicht von Facendia. Sie können falsch sein und ersetzen keine ärztliche Beratung.
Auf Wunsch fügst du sie unter **KI-Zugriff** ein und speicherst sie mit Datum. „Alle Gesundheitsdaten löschen“ entfernt
auch Antworten, die bei freigegebenen Gesundheitsdaten gespeichert wurden.

### Gesundheitsdaten im Add-on löschen (seit 0.6.0)

Alle Gesundheitsdaten (Tagebuch, Körperwerte, Laborwerte, Zielwerte) lassen sich auf einmal aus
dem Add-on löschen, auch bei ausgeschalteter Option (bei Trennung nach Personen nur die der
eigenen Person):

- in der App (Verbindung zum Home Assistant Add-on), die dafür `POST /api/v1/health/purge` aufruft,
- oder in der Weboberfläche unter **⋮ → Info und Einstellungen → Alle Gesundheitsdaten im Add-on löschen** (nur
  für die freigegebenen Benutzer, also nur bei eingeschalteter Option).

Die Datensätze werden dabei aus der Datenbank entfernt, nicht nur als gelöscht markiert, und die
Datenbank-Datei wird neu geschrieben. Wichtig:

- **Bereits erstellte Home-Assistant-Sicherungen bleiben, wie sie sind.** Auch eine Sicherung in
  der Cloud (Nabu Casa) enthält die Daten weiter. Wer sie auch dort nicht mehr haben will, löscht
  diese Sicherungen in Home Assistant unter **Einstellungen → System → Sicherungen**.
- **Ein Handy mit eingeschaltetem Schalter „Gesundheitsdaten mit Home Assistant abgleichen“ lädt
  seine Gesundheitsdaten beim nächsten Abgleich wieder hoch**, solange die Option im Add-on an ist.
  Vor dem Löschen deshalb den Schalter in der App ausschalten (oder die Option im Add-on).
- Die Daten auf den Handys bleiben erhalten; gelöscht wird nur im Add-on.

### Port

Unter **Konfiguration → Netzwerk** lässt sich der Port am Gerät ändern (Vorgabe 8099) oder
abschalten. Ohne Port am Gerät ist der Dienst nur noch für Home Assistant selbst erreichbar;
die App nutzt dann den Weg über die Integration (Abschnitt 5 b).

### Daten und Sicherung

Datenbank (`facendia.sqlite3`) und ein erzeugter Token liegen im privaten Datenordner `/data` des
Add-ons. Der Ordner ist Teil der Home-Assistant-Sicherung. Beim Entfernen des Add-ons werden die
Daten des Dienstes gelöscht; die Geräte behalten ihren eigenen Stand.

## 3. Weboberfläche im Seitenmenü

Nach dem Start erscheint links im Seitenmenü von Home Assistant der Eintrag **Facendia**
(Einkaufskorb). Er öffnet die Weboberfläche des Add-ons: Einkaufslisten, To-dos, Rezepte,
Essensplan, Lebensmittel und Preise, mit eingeschalteter Option auch die Gesundheitsdaten.
Was dort geändert wird, bekommt die App beim nächsten Abgleich.

Seit 0.10.0 sieht die Oberfläche aus wie die App (Einkaufszettel-Stil): Zettelstücke mit gerissenen
Kanten, eigene Symbole, Eingabe unten. Gesundheitsdaten stehen unter **Tagebuch** und **Körper**. Hell
oder dunkel richtet sich nach Home Assistant. Schriften und Symbole liegen im Add-on, es wird nichts
aus dem Internet geladen.

- Die Anmeldung übernimmt Home Assistant (Ingress). Es braucht keinen Token und keinen
  freigegebenen Port; die Seite läuft über Port 8100 im internen Netz des Supervisors, und der
  Dienst nimmt dort nur Anfragen vom Supervisor an (`172.30.32.2`).
- Öffnen dürfen die Weboberfläche alle angemeldeten Home-Assistant-Nutzer, nicht nur
  Administratoren. Gesundheitsdaten sehen dort nur die Benutzer aus der Option
  `gesundheitsdaten_benutzer` (Abschnitt 2).
- **Von unterwegs über Nabu Casa (Home Assistant Cloud):** Die Weboberfläche ist überall dort
  erreichbar, wo Home Assistant erreichbar ist – also auch über die Adresse von Nabu Casa
  (`https://<kennung>.ui.nabu.casa`) und in der Home-Assistant-App. Weitere Einstellungen braucht
  es nicht.
- **Tagebuch (seit 0.11.0):** Mit **+** neben einer Mahlzeit kommen Lebensmittel aus dem Bundeslebensmittelschlüssel,
  eigene und gescannte Lebensmittel oder Rezepte dazu; Geplantes lässt sich mit „Gegessen“ bestätigen. „Nicht gegessen“
  blendet einen Plan-Eintrag nur in diesem Browser aus. Barcodes scannen, Lebensmittel anlegen und Zutaten zuordnen geht
  in der App.
- **Einkauf:** Übernommene Zutaten öffnen einen schon gekauften Artikel wieder, statt ihn doppelt anzulegen. Unter
  **Plan** setzt der Einkaufswagen oben die ganze Woche ab heute auf die Liste.
- Lebensmittel aus Open Food Facts und dem BLS sind dort nur zu lesen; eigene Lebensmittel lassen
  sich anlegen und ändern. Löschen von Lebensmitteln gibt es nicht (die App löscht keine).

## 4. Integration: To-do-Listen und Kalender in Home Assistant

Die Integration zeigt jede Facendia-Einkaufsliste und die Aufgaben als To-do-Listen, den Essensplan als Kalender und stellt die Weiterleitung
für den Zugriff von außen bereit.

1. Die Integration aus `https://github.com/smarthome-assistant/facendia-integration` installieren (dort steht, wie es über
   HACS und wie es von Hand geht) und Home Assistant neu starten.
2. **Einstellungen → Geräte & Dienste → Integration hinzufügen → Facendia**.
3. **Adresse des Dienstes:** `http://127.0.0.1:8099` (Add-on auf demselben Gerät, Port am Gerät
   eingeschaltet). Ist der Port abgeschaltet, den internen Namen des Add-ons verwenden; er steht
   auf der Info-Seite des Add-ons unter „Hostname“, also `http://<hostname>:8099`.
4. **Token:** derselbe Wert wie in den Add-on-Optionen.

Danach gibt es je Liste eine Entität `todo.facendia_<name der liste>`. Einträge lassen sich in der
To-do-Karte anlegen, abhaken, umbenennen und löschen; die App erhält die Änderung beim nächsten
Abgleich. Änderungen aus der App erscheinen in Home Assistant nach spätestens 30 Sekunden.
Listen selbst (anlegen, umbenennen, löschen) verwaltet die App.

Seit Integration 0.4.0 (braucht das Add-on ab 0.11.0):

- **Mengen** stehen in der Beschreibung eines Artikels als erste Zeile „Menge: 2 l“ und lassen sich dort ändern. Der
  Name bleibt ohne Menge, damit Sprachbefehle den Artikel finden.
- **`todo.facendia_aufgaben`:** die Aufgaben mit Fälligkeit und Notiz. Abhaken einer wiederkehrenden Aufgabe legt wie in
  der App die nächste an. Erinnerungen und Wiederholung stellst du in der App ein.
- **`calendar.facendia_essensplan`:** je geplanter Mahlzeit ein ganztägiger Termin, z. B. „Abend: Linsensuppe“ (nur lesen).
- Gesundheitsdaten (Tagebuch, Körper- und Laborwerte) gibt die Integration nie an Home Assistant weiter.

Sprachbefehle: Home Assistant kennt für To-do-Listen Sätze, die die Liste beim Namen nennen
(Name der Entität = Name der Liste). Heißt die Liste „Einkaufsliste“, passt „Setze Milch auf die
Einkaufsliste“. Ist zusätzlich die eingebaute Integration „Einkaufsliste“ (shopping_list)
eingerichtet, kann der Satz dort landen; dann der Facendia-Liste einen eindeutigen Namen oder
Alias geben.

## 5. Zugriff von außen

Der Dienst spricht selbst nur HTTP. Über das Internet nur mit HTTPS zugreifen – sonst sind Token
und Daten mitlesbar.

### a) Port über eigenen Reverse-Proxy oder Portfreigabe (wie bei Grocy)

Ein Reverse-Proxy (zum Beispiel das Add-on „NGINX Proxy Manager“, Caddy oder Traefik) nimmt
HTTPS an und reicht an `http://<home-assistant>:8099` weiter. Eine reine Portfreigabe am Router
ohne HTTPS ist nicht zu empfehlen.

- Basis-URL in der App: `https://facendia.example.org`
- Token in der App: der Token aus den Add-on-Optionen
- Die App ruft auf: `https://facendia.example.org/api/v1/ping`, `…/api/v1/sync`
- Kopfzeile: `Authorization: Bearer <Token des Add-ons>`

Der Proxy muss die Kopfzeile `Authorization` durchreichen und Anfragen bis 4 MiB zulassen.

### b) Über die normale Home-Assistant-Adresse (Integration)

Ist Home Assistant schon von außen erreichbar (Home Assistant Cloud, eigener Proxy, VPN), braucht
es keinen zweiten Zugang. Die Integration reicht Anfragen an den Dienst weiter:

`https://<home-assistant>/api/facendia/<pfad>` → Dienst `/api/v1/<pfad>`

- Basis-URL in der App: die Adresse von Home Assistant, z. B. `https://zuhause.example.org`
- Token in der App: ein **langlebiges Zugriffstoken** von Home Assistant
  (Profil → Sicherheit → Langlebige Zugriffstoken → Token erstellen). Am besten ein eigener
  Home-Assistant-Benutzer nur für Facendia.
- Die App ruft auf: `https://zuhause.example.org/api/facendia/ping`, `…/api/facendia/sync`
- Kopfzeile: `Authorization: Bearer <Home-Assistant-Token>`

Auf diesem Weg braucht auch `ping` das Home-Assistant-Token. Der Token des Add-ons bleibt in
Home Assistant und wird der App nicht bekannt.

## 6. Schnittstelle (Kurzfassung)

| Aufruf | Zweck |
|---|---|
| `GET /api/v1/ping` | Kennung des Dienstes, ohne Token: `{"name","version","protocol","health"}` |
| `POST /api/v1/sync` | Abgleich: `{"deviceId","cursor","changes":[…]}` → `{"cursor","changes":[…]}` |
| `GET /api/v1/lists` | `{"lists":[…]}` – Einkaufslisten ohne gelöschte |
| `GET /api/v1/lists/{id}/items` | `{"items":[…]}` – Einträge einer Liste |
| `POST /api/v1/lists/{id}/items` | Eintrag anlegen, mindestens `{"name":"…"}` → 201 |
| `PATCH /api/v1/items/{id}` | Eintrag ändern, z. B. `{"checked":true}` |
| `DELETE /api/v1/items/{id}` | Eintrag löschen (Löschmarke) → 204 |
| `GET /api/v1/todos` | `{"todos":[…]}` – Aufgaben, offene zuerst nach Fälligkeit; `?open=1` nur offene (seit 0.9.0) |
| `POST /api/v1/todos` | Aufgabe anlegen, mindestens `{"title":"…"}` → 201 |
| `PATCH /api/v1/todos/{id}` | Aufgabe ändern, z. B. `{"done":true}` |
| `DELETE /api/v1/todos/{id}` | Aufgabe löschen (seit 0.11.0) |
| `GET /api/v1/meal_plan?date=JJJJ-MM-TT` | `{"entries":[…]}` – Essensplan eines Tages mit `recipeTitle`; auch `?from=…&to=…` (höchstens 31 Tage) |
| `POST /api/v1/health/purge` | Alle Gesundheitsdaten im Add-on endgültig löschen, Inhalt leer oder `{}` → `{"deleted": n}`; auch bei ausgeschalteter Option |
| `GET /api/v1/foods` | `{"foods":[…]}` – Produkte des Haushalts; `?barcode=…` filtert |
| `POST /api/v1/foods/barcode/{barcode}` | Produkt anlegen: vorhanden → 200, bei Open Food Facts geholt → 201, unbekannt → 404, nicht erreichbar → 502; `?refresh=1` holt neu |
| `GET /api/v1/prices` | `{"prices":[…]}` – Preise, neueste zuerst; `?barcode=…` oder `?name=…` filtert |
| `GET /api/v1/openprices?barcode=…` | `{"prices":[…],"attribution":"…"}` – gespeicherte Preise aus Open Prices, ohne Abruf |
| `POST /api/v1/openprices/barcode/{barcode}` | Preise dieses Barcodes bei Open Prices holen und die gespeicherten ersetzen; nicht erreichbar → 502 |
| `POST /api/v1/prices` | Preis anlegen: `{"name","priceCents","date":"JJJJ-MM-TT"}`, dazu wahlweise `store`, `barcode`, `quantity`, `unit` → 201 |

Die Weboberfläche (nur über Ingress, Port 8100) nutzt `GET ui/api/info`, `GET ui/api/state?tables=…`,
`PUT ui/api/{tabelle}/{id}` (Teiländerung), `DELETE ui/api/{tabelle}/{id}` (Löschmarke) und
`POST ui/api/health/purge` (Gesundheitsdaten löschen, nur für freigegebene Benutzer); die
Einzelheiten stehen in `facendia_dienst/ingress.py`.

Seit 0.6.0 gilt beim Löschen auf jedem Weg (Abgleich, Schnittstelle, Weboberfläche): Bekommt eine
Einkaufsliste eine Löschmarke, bekommen ihre Einträge auch eine; bei einem Rezept seine Zutaten.
Die Geräte erhalten diese Löschmarken beim nächsten Abgleich. Einträge im Essensplan, die auf ein
gelöschtes Rezept zeigen, bleiben stehen und erscheinen als „Rezept (nicht mehr vorhanden)“ oder
mit ihrem Freitext.

Abgeglichen werden nur `shopping_lists`, `list_items`, `todos`, `recipes`, `recipe_ingredients`,
`meal_plan`, `foods` und `price_entries`, mit eingeschalteter Option `gesundheitsdaten` auch
`diary_entries`, `body_measurements`, `lab_values` und `targets` (bei `targets` ist die Kennung
der Schlüssel des Ziels, `id` = `data.key`). Jede andere Tabelle führt zu HTTP 400. Bei Konflikten gewinnt die Änderung mit
dem größeren `updatedAt`; bei Gleichstand bleibt der Stand des Dienstes.

## 7. Fehlersuche

- **401** – Token fehlt oder ist falsch. Auf Weg b kommt 401 von Home Assistant
  (Home-Assistant-Token prüfen).
- **502 auf `/api/facendia/…`** – die Integration erreicht den Dienst nicht, oder ihr Token passt
  nicht mehr zum Add-on. Add-on läuft? Token in der Integration neu eintragen.
- **503 auf `/api/facendia/…`** – die Integration ist nicht geladen.
- **413** – Anfrage größer als 4 MiB; die App muss in kleineren Teilen abgleichen.
- **Seitenmenü „Facendia“ zeigt 403** – die Anfrage kam nicht vom Supervisor. Die Weboberfläche
  ist nur über Home Assistant erreichbar, nicht direkt über Port 8100.

Fehler und Wünsche: https://github.com/smarthome-assistant/facendia-addon/issues (öffentlich, bitte keine Token oder
Gesundheitsdaten hineinschreiben).
