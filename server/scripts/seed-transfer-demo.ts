import 'dotenv/config';
import { PrismaClient } from '../src/generated/prisma/client.js';

const prisma = new PrismaClient();
const companyId = 'transfer-ui-test';
async function main() {
  const url = process.env.DATABASE_URL;
  if (!url || new URL(url).pathname !== '/stockroom_schema_test' || !['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname)) throw new Error('This synthetic demo may only run against a local stockroom_schema_test database.');
  await prisma.$transaction(async tx => {
    const previous = await tx.company.findUnique({where:{id:companyId}});
    if (previous && previous.name !== 'Transfer Demo (Synthetic)') throw new Error('Demo company ID already belongs to a different company.');
    await tx.company.upsert({where:{id:companyId},update:{},create:{id:companyId,name:'Transfer Demo (Synthetic)'}});
    const yard = await tx.site.upsert({where:{companyId_code:{companyId,code:'DEMO-YARD'}},update:{},create:{companyId,name:'Demo Yard',code:'DEMO-YARD',isCuttingYard:true}});
    const store = await tx.site.upsert({where:{companyId_code:{companyId,code:'DEMO-STORE'}},update:{},create:{companyId,name:'Demo Showroom',code:'DEMO-STORE'}});
    const origin = await tx.location.upsert({where:{companyId_siteId_code:{companyId,siteId:yard.id,code:'DEMO-RACK'}},update:{},create:{companyId,siteId:yard.id,name:'Dispatch Rack',code:'DEMO-RACK'}});
    await tx.location.upsert({where:{companyId_siteId_code:{companyId,siteId:store.id,code:'DEMO-RECV'}},update:{},create:{companyId,siteId:store.id,name:'Receiving Rack',code:'DEMO-RECV'}});
    const role=await tx.staffRole.upsert({where:{companyId_name:{companyId,name:'Administrator'}},update:{},create:{companyId,name:'Administrator'}});
    const staff=await tx.staff.upsert({where:{companyId_employeeCode:{companyId,employeeCode:'TRANSFER001'}},update:{},create:{companyId,roleId:role.id,employeeCode:'TRANSFER001',name:'Transfer Demo Administrator'}});
    if(staff.roleId!==role.id || !staff.isActive) throw new Error('Existing demo account has a different role or is inactive.');
    for (const siteId of [yard.id,store.id]) await tx.staffSite.upsert({where:{companyId_staffId_siteId:{companyId,staffId:staff.id,siteId}},update:{},create:{companyId,staffId:staff.id,siteId}});
    const item=await tx.itemVariant.upsert({where:{companyId_code:{companyId,code:'DEMO-TILE'}},update:{},create:{companyId,code:'DEMO-TILE',name:'Synthetic Tile 600x600',baseUnit:'BOX',category:'TILES'}});
    if(item.baseUnit!=='BOX') throw new Error('Demo item unit changed; stop.');
    const key='phase4-demo-opening';
    if (!await tx.stockMovement.findUnique({where:{companyId_idempotencyKey:{companyId,idempotencyKey:key}}})) {
      await tx.stockMovement.create({data:{companyId,siteId:yard.id,locationId:origin.id,itemVariantId:item.id,actorId:staff.id,grade:'GOOD',movementType:'OPENING_STOCK',quantity:'50',unit:'BOX',baseQuantity:'50',baseUnit:'BOX',conversionFactor:'1',idempotencyKey:key,reference:'Synthetic Phase 4 demo opening'}});
    }
  });
  console.log('Synthetic transfer company ready. Company ID: transfer-ui-test; Employee code: TRANSFER001. Set a local password using staff:set-password.');
}
try { await main(); } finally { await prisma.$disconnect(); }
