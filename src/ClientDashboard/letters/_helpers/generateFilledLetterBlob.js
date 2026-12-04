// src/ClientDashboard/letters/_helpers/generateFilledLetterBlob.js
// Fills a Word template's {fields}. (docxtemplater 3.67 refuses the old xmlParser option:
// "Unexpected properties: xmlParser", so letters could not be made.)
import PizZip from "pizzip";
import Docxtemplater from "docxtemplater";

export async function generateFilledLetterBlob(templateBuffer, values) {
  const zip = new PizZip(templateBuffer);
  const doc = new Docxtemplater(zip, {
    paragraphLoop: true,
    linebreaks: true,
    parser: (tag) => ({ get: (scope) => scope[tag] }),
  });
  doc.render(values);
  return doc.getZip().generate({ type: "blob" });
}
