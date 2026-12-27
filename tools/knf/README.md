# Lista ostrzeżeń KNF z komputera

KNF nie odpowiada serwerom GitHuba, więc listę pobiera zwykły komputer. Codziennie sprawdza on gałąź `dane-knf`
i tylko wtedy, gdy lista ma ponad 6 dni, pobiera nową ze strony KNF i ją wysyła. Zadanie może działać na kilku
komputerach naraz: gdy jeden odświeży listę, pozostałe nic nie robią. Bazę uzupełnia stamtąd `npm run knf`
(workflow „Dotacje unijne”, dwa razy dziennie). Po 14 dniach bez odświeżenia portal przestaje pokazywać listę.

Do publicznego repozytorium trafiają tylko numery KRS, rodzaj sprawy, kto ją zaczął i rodzaj orzeczenia.

Potrzebne: Node.js 22.18 lub nowszy, Git zalogowany do GitHuba, komputer włączony i zalogowany użytkownik.

**Mac**, w katalogu repozytorium:

```bash
bash tools/knf/zainstaluj-mac.sh
```

**Windows**, w PowerShellu, w katalogu repozytorium:

```powershell
powershell -ExecutionPolicy Bypass -File tools\knf\zainstaluj-windows.ps1
```

Dziennik jest w pliku `.krs-scaner-knf/log.txt` w katalogu użytkownika. Po zmianie skryptu w repozytorium uruchom
instalację jeszcze raz. Usunięcie zadania: ten sam skrypt z `--usun` (Mac) albo `-Usun` (Windows).
