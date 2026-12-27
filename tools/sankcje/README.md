# Polska lista sankcyjna z komputera

Strona gov.pl nie odpowiada serwerom GitHuba, więc listę MSWiA pobiera zwykły komputer. Dwa razy dziennie sprawdza
gałąź `dane-sankcje` i tylko wtedy, gdy lista ma ponad 20 godzin, pobiera nową i ją wysyła. Zadanie może działać na
kilku komputerach naraz. Bazę uzupełnia stamtąd `npm run sankcje`. Po 7 dniach bez odświeżenia portal przestaje
pokazywać listę i pisze, że jej nie sprawdził.

Do publicznego repozytorium trafiają tylko numery KRS lub NIP spółek i daty wpisu: bez nazw, osób i uzasadnień.
Zadanie jest osobne od listy KNF, więc można je włączyć lub usunąć niezależnie.

Potrzebne: Node.js 22.18 lub nowszy, Git zalogowany do GitHuba, komputer włączony i zalogowany użytkownik.

**Mac**, w katalogu repozytorium:

```bash
bash tools/sankcje/zainstaluj-mac.sh
```

**Windows**, w PowerShellu, w katalogu repozytorium:

```powershell
powershell -ExecutionPolicy Bypass -File tools\sankcje\zainstaluj-windows.ps1
```

Dziennik jest w pliku `.krs-scaner-sankcje/log.txt` w katalogu użytkownika. Po zmianie skryptu w repozytorium uruchom
instalację jeszcze raz. Usunięcie zadania: ten sam skrypt z `--usun` (Mac) albo `-Usun` (Windows).
