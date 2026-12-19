import assert from "node:assert/strict";
import { generateItemCode } from "./itemCode.service.js";

const sourceId = "TEST-ITEMMASTER-V1";

const firstCode = generateItemCode(sourceId, 2);
const repeatedCode = generateItemCode(sourceId, 2);
const differentRowCode = generateItemCode(sourceId, 3);

assert.equal(firstCode, repeatedCode);
assert.notEqual(firstCode, differentRowCode);

const codes = new Set<string>();

for (let row = 2; row <= 6513; row++) {
  codes.add(generateItemCode(sourceId, row));
}

assert.equal(codes.size, 6512);

assert.throws(
  () => generateItemCode("", 2),
  /Source ID is required/
);

assert.throws(
  () => generateItemCode(sourceId, 1),
  /Invalid Excel row number/
);

console.log("Stable item code test passed");
console.log("Different row code test passed");
console.log("Unique codes generated:", codes.size);
console.log("Invalid input tests passed");