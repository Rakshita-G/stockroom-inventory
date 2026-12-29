import 'dotenv/config';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { app } from '../src/app.js';
import { issueAccessToken } from '../src/lib/auth.js';

process.env.JWT_SECRET ??= 'test-only-jwt-secret-32-characters-minimum';
if (!process.env.DATABASE_URL || new URL(process.env.DATABASE_URL).pathname !== '/stockroom_schema_test') throw new Error('Transfer tests require stockroom_schema_test.');
const prisma = new PrismaClient();
let server: ReturnType<typeof app.listen>;
let url = '';
const companies: string[] = [];
before(async () => {
  server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('API failed to start');
  url = 'http://127.0.0.1:' + address.port + '/api';
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  for (const companyId of companies) {
    await prisma.transferLine.deleteMany({ where: { companyId } });
    await prisma.transfer.deleteMany({ where: { companyId } });
    await prisma.$executeRaw`ALTER TABLE "stock_movements" DISABLE TRIGGER "stock_movements_append_only"`;
    try {
      await prisma.stockMovement.deleteMany({ where: { companyId } });
      await prisma.$executeRaw`DELETE FROM "stock_movement_balances" WHERE "company_id" = ${companyId}`;
    } finally { await prisma.$executeRaw`ALTER TABLE "stock_movements" ENABLE TRIGGER "stock_movements_append_only"`; }
    await prisma.staffSite.deleteMany({ where: { companyId } });
    await prisma.staff.deleteMany({ where: { companyId } });
    await prisma.staffRole.deleteMany({ where: { companyId } });
    await prisma.location.deleteMany({ where: { companyId } });
    await prisma.site.deleteMany({ where: { companyId } });
    await prisma.itemVariant.deleteMany({ where: { companyId } });
    await prisma.company.delete({ where: { id: companyId } });
  }
  await prisma.$disconnect();
});
type Json = Record<string, any>;
async function call(token:string, path:string, body?:unknown) {
  const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization:'Bearer '+token, ...(body === undefined ? {} : {'content-type':'application/json'}) }, body:body===undefined ? undefined : JSON.stringify(body) });
  return { status:response.status, data:await response.json() as Json };
}
async function fixture(steel = false) {
  const companyId = randomUUID(); companies.push(companyId);
  await prisma.company.create({data:{id:companyId,name:'Transfer test'}});
  const origins = await prisma.site.create({data:{companyId,name:'Test yard',code:'YARD'}});
  const destination = await prisma.site.create({data:{companyId,name:'Test showroom',code:'STORE'}});
  const unrelated = await prisma.site.create({data:{companyId,name:'Other showroom',code:'OTHER'}});
  const originLocation = await prisma.location.create({data:{companyId,siteId:origins.id,name:'Rack A',code:'A'}});
  const destinationLocation = await prisma.location.create({data:{companyId,siteId:destination.id,name:'Rack B',code:'B'}});
  async function staff(roleName:string,siteId:string,code:string) {
    const role = await prisma.staffRole.upsert({where:{companyId_name:{companyId,name:roleName}},update:{},create:{companyId,name:roleName}});
    const person = await prisma.staff.create({data:{companyId,roleId:role.id,employeeCode:code,name:code}});
    await prisma.staffSite.create({data:{companyId,staffId:person.id,siteId}});
    return { id:person.id, token:issueAccessToken(person.id,companyId) };
  }
  const yard = await staff('Yard Supervisor',origins.id,'YARD001');
  const receiver = await staff('Showroom Manager',destination.id,'STORE001');
  const viewer = await staff('Viewer',origins.id,'VIEW001');
  const outsider = await staff('Showroom Manager',unrelated.id,'OTHER001');
  const admin = await staff('Administrator',origins.id,'ADMIN001');
  const item = await prisma.itemVariant.create({data:{companyId,name:steel?'Steel test':'Tile test',code:'ITEM',baseUnit:steel?'KG':'BOX',category:steel?'STEEL':'TILES'}});
  await prisma.stockMovement.create({data:{companyId,siteId:origins.id,locationId:originLocation.id,itemVariantId:item.id,actorId:yard.id,grade:'GOOD',movementType:'OPENING_STOCK',quantity:'100',baseQuantity:'100',unit:item.baseUnit,baseUnit:item.baseUnit,conversionFactor:'1',idempotencyKey:randomUUID()}});
  const draft = {originSiteId:origins.id,originLocationId:originLocation.id,destinationSiteId:destination.id,destinationLocationId:destinationLocation.id,
    truckNumber:'TEST TRUCK',driverName:'Test Driver',loadedBy:'Test Loader',reference:'TEST TRANSFER',weighbridgeSlip:steel?'TEST-SLIP':null,
    lines:[{itemVariantId:item.id,quantity:steel?'100':'8',unit:item.baseUnit,grade:'GOOD',...(steel?{dispatchedPieces:'10',dispatchedWeightKg:'100'}:{})}]};
  async function balance(siteId:string) {
    const total = await prisma.stockMovement.aggregate({where:{companyId,siteId,itemVariantId:item.id,grade:'GOOD'},_sum:{baseQuantity:true}});
    return total._sum.baseQuantity?.toString() ?? '0';
  }
  return {companyId,origins,destination,originLocation,destinationLocation,yard,receiver,viewer,outsider,admin,item,draft,balance};
}

test('draft, dispatch, in transit, partial receipt and closure preserve exact stock and document shortage', async () => {
  const f = await fixture();
  const created = await call(f.yard.token,'/transfers',f.draft); assert.equal(created.status,201); const id = created.data.id;
  const lineId = created.data.lines[0].id;
  assert.equal(await f.balance(f.origins.id),'100'); assert.equal(await f.balance(f.destination.id),'0');
  assert.equal((await call(f.receiver.token,'/transfers/'+id+'/receive',{lines:[{lineId,receivedQuantity:'8'}]})).status,409);
  assert.equal((await call(f.yard.token,'/transfers/'+id+'/dispatch',{})).status,200);
  assert.equal(await f.balance(f.origins.id),'92'); assert.equal(await f.balance(f.destination.id),'0');
  const transit = await call(f.receiver.token,'/stock-in-transit'); assert.equal(transit.data.balances[0].quantity,'8');
  assert.equal((await call(f.receiver.token,'/transfers/'+id+'/receive',{lines:[{lineId,receivedQuantity:'6'}]})).status,400);
  assert.equal(await f.balance(f.destination.id),'0');
  const body={lines:[{lineId,receivedQuantity:'6',shortageReason:'Two boxes missing'}]};
  const received=await call(f.receiver.token,'/transfers/'+id+'/receive',body); assert.equal(received.status,200); assert.equal(received.data.requiresReview,true); assert.equal(received.data.lines[0].receivedQuantity,'6');
  assert.equal(await f.balance(f.destination.id),'6');
  assert.equal((await call(f.receiver.token,'/stock-in-transit')).data.balances.length,0);
  assert.equal((await call(f.receiver.token,'/transfers/'+id+'/receive',body)).status,409);
  assert.equal((await call(f.admin.token,'/transfers/'+id+'/close-review',{note:'Verified missing stock; no further credit.'})).status,200);
  assert.equal(await f.balance(f.destination.id),'6');
  assert.equal((await call(f.admin.token,'/transfers/'+id+'/close-review',{note:'duplicate'})).status,409);
});
test('role, active assignment and company isolation protect transfer data and writes',async()=>{
  const f=await fixture(); const other=await fixture();
  const context=await call(f.yard.token,'/transfers/context'); assert.equal(context.status,200); assert.equal(context.data.sites.length,3);
  assert.equal(context.data.sites.some((s:Json)=>s.id===other.origins.id),false);
  assert.equal((await call(f.viewer.token,'/transfers',f.draft)).status,403);
  assert.equal((await call(f.yard.token,'/transfers',{...f.draft,destinationSiteId:other.destination.id,destinationLocationId:other.destinationLocation.id})).status,400);
  const t=await call(f.yard.token,'/transfers',f.draft); assert.equal(t.status,201);
  assert.equal((await call(f.viewer.token,'/transfers/'+t.data.id+'/dispatch',{})).status,403);
  assert.equal((await call(f.outsider.token,'/transfers')).data.length,0);
  assert.equal((await call(other.yard.token,'/transfers/'+t.data.id)).status,404);
  await prisma.staffSite.delete({where:{companyId_staffId_siteId:{companyId:f.companyId,staffId:f.yard.id,siteId:f.origins.id}}});
  assert.equal((await call(f.yard.token,'/transfers/'+t.data.id+'/dispatch',{})).status,403);
});
test('dispatch insufficient stock rolls back and direct transfer ledger entries are blocked',async()=>{
  const f=await fixture();
  const t=await call(f.yard.token,'/transfers',{...f.draft,lines:[{...f.draft.lines[0],quantity:'101'}]});
  assert.equal(t.status,201); assert.equal((await call(f.yard.token,'/transfers/'+t.data.id+'/dispatch',{})).status,409);
  assert.equal((await call(f.yard.token,'/transfers/'+t.data.id)).data.status,'DRAFT');assert.equal(await f.balance(f.origins.id),'100');
  const direct=await call(f.admin.token,'/stock-movements',{siteId:f.origins.id,locationId:f.originLocation.id,itemVariantId:f.item.id,movementType:'TRANSFER_DISPATCH',grade:'GOOD',quantity:'-1',unit:'BOX',idempotencyKey:randomUUID()});
  assert.equal(direct.status,400);
});
test('concurrent receipts credit exactly once; wholly absent line credits nothing',async()=>{
  const f=await fixture();const t=await call(f.yard.token,'/transfers',f.draft);assert.equal(t.status,201);
  assert.equal((await call(f.yard.token,'/transfers/'+t.data.id+'/dispatch',{})).status,200);
  const body={lines:[{lineId:t.data.lines[0].id,receivedQuantity:'8'}]};
  const results=await Promise.all([call(f.receiver.token,'/transfers/'+t.data.id+'/receive',body),call(f.receiver.token,'/transfers/'+t.data.id+'/receive',body)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal(await f.balance(f.destination.id),'8');
  const zero=await call(f.yard.token,'/transfers',f.draft);assert.equal(zero.status,201);
  assert.equal((await call(f.yard.token,'/transfers/'+zero.data.id+'/dispatch',{})).status,200);
  const missing=await call(f.receiver.token,'/transfers/'+zero.data.id+'/receive',{lines:[{lineId:zero.data.lines[0].id,receivedQuantity:'0',shortageReason:'Missing'}]});
  assert.equal(missing.status,200);assert.equal(missing.data.requiresReview,true);assert.equal(await f.balance(f.destination.id),'8');
});
test('steel requires actual measurement and over 0.5% weight variance must have yard supervisor closure note',async()=>{
  const f=await fixture(true);
  const invalid=await call(f.yard.token,'/transfers',{...f.draft,weighbridgeSlip:null});assert.equal(invalid.status,400);
  const t=await call(f.yard.token,'/transfers',f.draft);assert.equal(t.status,201);const id=t.data.id;
  assert.equal((await call(f.yard.token,'/transfers/'+id+'/dispatch',{})).status,200);
  const body={lines:[{lineId:t.data.lines[0].id,receivedQuantity:'99',receivedPieces:'10',receivedWeightKg:'99',shortageReason:'Measured variance'}]};
  assert.equal((await call(f.receiver.token,'/transfers/'+id+'/receive',body)).status,400);
  assert.equal(await f.balance(f.destination.id),'0');
  const received=await call(f.receiver.token,'/transfers/'+id+'/receive',{...body,receiptWeightEvidence:'TEST-IN'});
  assert.equal(received.status,200);assert.equal(received.data.lines[0].weightReview,true);assert.equal(await f.balance(f.destination.id),'99');
  assert.equal((await call(f.admin.token,'/transfers/'+id+'/close-review',{note:'Admin only'})).status,403);
  assert.equal((await call(f.yard.token,'/transfers/'+id+'/close-review',{note:'Yard supervisor verified measured discrepancy.'})).status,200);
});
