import { expect, it } from "vitest";
import { parseFinancialStatement } from "./parse.js";

// Minimalne pliki XML do testowania parsera, bez podpisów i danych z rejestrów.
// Parser jest niezależny od wersji. Obejmujemy też ten sam numer schemy przy różnych wariantach.
for (const kind of ["Mikro", "Mala", "Inna", "Op"]) {
  for (const version of ["1-0", "1-1", "1-2", "1-3", "2-0"]) {
    for (const unit of ["WZlotych", "WTysiacach"]) {
      const code = "Jednostka" + kind + unit;
      const suffix = kind === "Inna" ? "" : "Jednostka" + kind;
      const row = "<A><KwotaA>0</KwotaA><KwotaB>2</KwotaB></A>";
      const pl = kind === "Inna" || kind === "Mala" ? "<RZiSPor>" + row + "</RZiSPor>" : row;
      const xml = `<${code}>
        <Naglowek><KodSprawozdania wersjaSchemy="${version}">${code}</KodSprawozdania>
          <OkresOd>2024-01-01</OkresOd><OkresDo>2024-12-31</OkresDo></Naglowek>
        <WprowadzenieDoSprawozdaniaFinansowego><P_1><NazwaFirmy>Testowa Orbita QXZ</NazwaFirmy></P_1></WprowadzenieDoSprawozdaniaFinansowego>
        <Bilans${suffix}><Aktywa><KwotaA>7</KwotaA><KwotaB>6</KwotaB></Aktywa><Pasywa><KwotaA>7</KwotaA></Pasywa></Bilans${suffix}>
        <RZiS${suffix}>${pl}</RZiS${suffix}>
      </${code}>`;
      it(code + "-" + version + ".xml", () => {
        const st = parseFinancialStatement(xml);
        const scale = unit === "WTysiacach" ? 1000 : 1;
        expect(st.schemaVersion).toBe(version);
        expect(st.layout).toEqual({ bs: kind.toLowerCase(), pl: kind.toLowerCase() });
        expect(st.companyName).toBe("Testowa Orbita QXZ");
        expect(st.lines.map(l => [l.current, l.prior])).toEqual([[7 * scale, 6 * scale], [7 * scale, null], [0, 2 * scale]]);
      });
    }
  }
}
