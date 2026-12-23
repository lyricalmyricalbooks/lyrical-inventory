// A private goal must survive reopening the offline shop without moving copies.
import { startRig } from './rig.mjs';
const rig = await startRig('Shop agent', { port: 5318 });
const { page, check } = rig;
await rig.run(async () => {
  page.setDefaultTimeout(8000);
  const journalResults = await page.evaluate(async () => {
    const { journal } = await import('/src/agent/journal.js');
    const data = new Map();
    let authorized = true;
    const cloud = {
      async pull() { return [...data.values()]; },
      async push(uid, record, proposal) {
        const latest = data.get(record.id);
        if ((latest?.revision || 0) !== record.revision) return latest;
        if (proposal && data.get(proposal.id)?.payload !== proposal.payload) throw Error('Stale approval');
        const saved = {id: record.id, payload: record.payload, revision: record.revision+1};
        data.set(record.id,saved);
        return saved;
      },
    };
    const a=journal('device-a',()=>authorized,cloud);
    const b=journal('device-b',()=>authorized,cloud);
    await Promise.all([a.load(),b.load()]);
    const proposal={id:'batch-1',kind:'proposal',status:'open'};
    await a.save(proposal);
    await a.sync();
    await b.sync();
    const claim={id:'execution-1',status:'Executing'};
    const attempts=await Promise.allSettled([a.claim({...claim,attempt:'a'},proposal.id),b.claim({...claim,attempt:'b'},proposal.id)]);
    await a.save({...proposal,status:'dismissed'});
    await a.sync();
    await b.save({...proposal,status:'changed'});
    await b.sync();
    const conflict=b.list().some(row=>row.conflict && row.status==='dismissed');
    authorized=false;
    const denied=await a.save({id:'another'}).then(()=>false,()=>true);
    return {wins:attempts.filter(x=>x.status==='fulfilled').length,conflict,denied};
  });
  check(journalResults.wins===1,'only one device claims an approval');
  check(journalResults.conflict,'a newer decision survives a stale edit');
  check(journalResults.denied,'a lost publisher session cannot save');
  const before = await rig.book('harbour');
  const visit = async () => {
    await page.evaluate(() => {
      const rows=new Map();
      window.agentCloud={
        async pull(){return [...rows.values()];},
        async push(uid,record,proposal){
          if(proposal && rows.get(proposal.id)?.payload!==proposal.payload)throw Error('Stale proposal');
          const current=rows.get(record.id);
          if((current?.revision||0)!==record.revision)return current;
          const next={id:record.id,revision:record.revision+1,payload:record.payload};
          rows.set(record.id,next);
          return next;
        },
      };
      window.switchBook('harbour');
      window.switchTab('intel');
    });
    await page.locator('[data-agent="enable"]').click();
    await page.waitForSelector('.ag-desk:not([hidden])');
  };
  const tool = async (selector) => {
    await page.locator('.ag-bar [data-key="settings"]').click();
    await page.locator(`.ag-root ${selector}`).click();
  };
  await visit();
  await tool('[data-agent="bulk"]');
  await page.selectOption('#intel-operation','listPrice');
  await page.fill('#intel-search','Harbour Lights');
  await page.fill('#intel-value','26');
  await page.locator('[data-action="intel.preview"]').click();
  const apply=page.locator('.ag-root [data-action="intel.apply"]').first();
  await apply.click();
  await page.locator('#m-confirm-ok').waitFor();
  const price=()=>page.evaluate(()=>window.__shotsMain.BOOKS.harbour.listPrice);
  check(await price()===24,'price stays unchanged before confirmation');
  await page.locator('#m-confirm-ok').click();
  await page.waitForFunction(()=>window.__shotsMain.BOOKS.harbour.listPrice===26,null,{timeout:8000});
  await page.locator('[data-agent="page"][data-key="assistant"]').click();
  await page.locator('[data-agent="view"][data-key="record"]').click();
  await page.locator('.ag-entry').first().click();
  await page.locator('.ag-detail [data-agent="undo-edits"]').click();
  if (await page.locator('#m-confirm-ok').isVisible()) await page.locator('#m-confirm-ok').click();
  await page.waitForFunction(()=>window.__shotsMain.BOOKS.harbour.listPrice===24,null,{timeout:8000});
  check(await price()===24,'Undo restores the original price');
  await page.locator('.ag-trigger').click();
  await page.locator('.ag-drawer [data-fold="drawer-more"] summary').click();
  await page.locator('.ag-drawer [data-agent="new"]').click();
  await page.fill('#ag-goal [name="name"]', 'Fair weekend');
  await page.fill('#ag-goal [name="target"]', '12');
  await page.locator('#ag-goal button[type="submit"]').click();
  await page.waitForSelector('[data-agent="pack"]');
  check((await rig.book('harbour')).stock === before.stock, 'packing a draft leaves stock alone');
  await page.reload();
  await page.waitForFunction(() => window.__shotsReady);
  await visit();
  await tool('[data-key="goals"]');
  await page.getByText('Fair weekend', { exact: true }).waitFor();
  await page.locator('[data-agent="check"]').first().click();
  await page.locator('[data-agent="pack"]').first().click();
  check(
    (await page.locator('.st-book-qty[data-book-id="harbour"]').inputValue()) === '12',
    'reopened goal fills the Fair Kit draft',
  );
  check((await rig.book('harbour')).stock === before.stock, 'reviewing a list leaves stock alone');
  await page.evaluate(()=>{
    window.closeM('fair-kit');
    window.switchTab('dashboard');
    document.querySelector('#role-toggle-btn').click();
  });
  await page.keyboard.press('Control+j');
  check(await page.evaluate(()=>window.isAuthor() && !window.shopAgent && !document.querySelector('.ag-drawer[open]') &&
    !document.querySelector('.ag-trigger:not([hidden])') && !document.querySelector('.ag-desk:not([hidden])')),
    'Author view removes agent controls, workspace, and keyboard access');
  await page.evaluate(()=>document.querySelector('#role-toggle-btn').click());
  await page.locator('.ag-trigger').waitFor();
  check(await page.evaluate(()=>!!window.shopAgent?.ready()),'publisher access returns with the publisher view');
});
