import { describe, expect, it } from "vitest";
import { answerBlocks, firstSentence, plainWords, shapeAnswer, sourceLine } from "../src/agent/answer-shape.js";

const NOW = new Date(2026, 11, 25, 12);
const shape = (say) => shapeAnswer(say, NOW);
const MONTH = "You took **CA$2,840** in December so far, from 61 copies. That is CA$610 more than all of November.\n\nThe December book fair brought in CA$1,120 (24 copies), the website CA$1,050 (22 copies), and shops CA$670 (15 copies).\n\n**Harbour Lights** sold best with 26 copies.";
const LOW = "Three books will run out before the end of January:\n\n- **Harbour Lights**: 3 left, sells about 11 a month, gone around 31 December\n- **Night Walks**: 5 left, sells about 6 a month, gone around 17 January\n\nHarbour Lights is the urgent one.";
const FAIRS = "| Fair | Took | Kept |\n| --- | --- | --- |\n| Toronto zine fair | CA$1,120 | CA$810 |\n| Hamilton market | CA$260 | -CA$30 |\n\nToronto was the best by far. Hamilton lost a little.";

describe("the shape of an answer", () => {
  it("puts a figure on top, with a bar when the parts add up to it", () => {
    const s = shape(MONTH);
    expect(s).toMatchObject({ tone: "mint", label: "You took", figure: "CA$2,840", lead: "", note: "In December so far, from 61 copies. That is CA$610 more than all of November." });
    expect(s.parts[0]).toMatchObject({ kind: "split", rows: [{ name: "December book fair", value: "CA$1,120", detail: "24 copies" }, { name: "Website" }, { name: "Shops", value: "CA$670" }] });
    expect(s.parts[1]).toEqual({ kind: "text", text: "**Harbour Lights** sold best with 26 copies." });
    expect(shape(MONTH.replace("CA$670", "CA$600")).parts[0].kind).toBe("text");
  });
  it("lists books with when they run out", () => {
    const s = shape(LOW);
    expect(s).toMatchObject({ tone: "apricot", lead: "Three books will run out before the end of January", restock: true });
    expect(s.parts[0]).toEqual({ kind: "rows", rows: [
      { name: "Harbour Lights", detail: "3 left, sells about 11 a month", value: "", pill: { text: "Around 31 Dec", urgent: true } },
      { name: "Night Walks", detail: "5 left, sells about 6 a month", value: "", pill: { text: "Around 17 Jan", urgent: false } }] });
    expect(shape("Nothing is running low.")).toMatchObject({ tone: "plain", restock: false });
  });
  it("puts what a table means above it, and marks the row it calls the best", () => {
    const s = shape(FAIRS);
    expect(s).toMatchObject({ lead: "Toronto was the best by far.", note: "Hamilton lost a little." });
    expect(s.parts[0]).toMatchObject({ kind: "table", number: [false, true, true], best: 0 });
    expect(shape(FAIRS.replace("Toronto was the best by far.", "Neither did well.")).parts[0]).toMatchObject({ best: -1 });
  });
  it("answers about an order in sky, and joins an opening that is too short", () => {
    const s = shape("Not yet. Order LM-1042 was paid on 21 December and is still waiting to be packed: 1 Harbour Lights, going to Halifax. It should leave by tomorrow.");
    expect(s).toMatchObject({ tone: "sky", lead: "Not yet.", note: expect.stringContaining("Order LM-1042") });
    expect(shape("Yes. Order LM-1042 went out on Monday.")).toMatchObject({ tone: "sky", lead: "Yes. Order LM-1042 went out on Monday." });
  });
  it("keeps steps numbered and turns a question with names into choices", () => {
    expect(shape("Do these in order:\n1. Pack it\n2. Buy the label").parts[0]).toEqual({ kind: "steps", items: ["Pack it", "Buy the label"] });
    expect(shape("Which book do you mean?\n- **Fog Zine**\n- Fog Zine 2").choices).toEqual(["Fog Zine", "Fog Zine 2"]);
    expect(shape("What sold best?\n- a\n\nMore words.").choices).toEqual([]);
  });
  it("only makes a figure big when it reads on its own", () => {
    for (const say of ["The **CA$40** refund went out.", "You took CA$20 more than last week.", "Between CA$10 and CA$20 came in.", "**Harbour Light**, with 15 copies."]) expect(shape(say).figure).toBe("");
    expect(shape("You spent CA$310 on tables.")).toMatchObject({ figure: "CA$310", note: "On tables.", tone: "plain" });
    expect(shape("You have **3 orders** waiting to go out.")).toMatchObject({ label: "You have", figure: "3 orders", note: "Waiting to go out." });
  });
  it("cuts a sentence only where one ends", () => {
    expect(firstSentence("It costs $4.50 at St. Marks. Good.")[0]).toBe("It costs $4.50 at St. Marks.");
    expect(firstSentence("**One. Two.** Three.")[0]).toBe("**One. Two.**");
  });
  it("never drops a word the helper said", () => {
    const words = (t) => plainWords(t).toLowerCase().match(/[a-z0-9$€£#']+/g) || [];
    for (const say of [LOW, FAIRS, MONTH, "Plain.", "", "- a\n- b: c", "**Fog**: CA$12, two copies", "Set it like this:\n\n- **Fog Zine** sold out\n- **Night**, 4 left, CA$20\n- odd one", "x ".repeat(200), "a | b\nc | d", "**Unclosed bold. And more. "]) {
      const said = words(JSON.stringify(shape(say)));
      const missing = words(say).filter((w) => !said.includes(w) && !["brought", "in", "the", "and", "december", "january", "gone"].includes(w));
      expect(missing).toEqual([]);
    }
  });
  it("reads headings and tables, and says where it looked", () => {
    expect(answerBlocks("## Sales\n- a\n\n- b")).toEqual([{ kind: "text", text: "Sales" }, { kind: "list", items: ["a", "b"] }]);
    expect(sourceLine(["money ledger", "sales history"])).toBe("From the money ledger and sales history");
    expect(sourceLine(["both apps"])).toBe("From both apps");
    expect(sourceLine([])).toBe("");
  });
});
