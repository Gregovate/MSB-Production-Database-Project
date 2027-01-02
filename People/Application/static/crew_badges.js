// GAL 2027-01-02 | No PIN, operator email, role or login URL in the QR.
(() => {
  'use strict';
  const get = id => document.getElementById(id);
  const node = (tag, text) => {
    const n = document.createElement(tag);
    n.textContent = text;
    return n;
  };
  let roster = [];
  const selected = new Set();
  function update() {
    get('run').disabled = !selected.size;
    get('run').textContent = 'Print selected (' + selected.size + ')';
  }
  function draw() {
    get('list').replaceChildren();
    const visible = roster.filter(r => (r.person_name+' '+r.person_id).toLowerCase().includes(get('search').value.trim().toLowerCase()));
    for (const row of visible) {
      const item = document.createElement('article');
      const name = node('span', row.person_name+' · #'+row.person_id);
      name.append(node('small', [row.crew && 'Production Crew',row.candidate && 'Captain candidate',row.reason || (row.badge_id ? 'Issued':'Ready')].filter(Boolean).join(' · ')));
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('aria-label','Print '+row.person_name);
      box.disabled = !!row.reason || !row.badge_id;
      box.checked = selected.has(row.badge_id);
      box.onchange = () => {
        if (box.checked) selected.add(row.badge_id);
        else selected.delete(row.badge_id);
        update();
      };
      item.append(box,name);
      if (row.badge_id || !row.reason) {
        const action = row.badge_id ? 'revoke':'issue';
        const button = node('button',row.badge_id ? 'Revoke':'Issue badge');
        if (row.badge_id) button.className='danger';
        button.onclick = () => {
          const command={action, person_id:row.person_id, expected:row.badge_id};
          if (row.badge_id) {
            if (confirm('Revoke badge for '+name.firstChild.textContent+'?')) load(command);
            return;
          }
          const dialog=get('enroll');
          get('who').textContent=name.firstChild.textContent;
          dialog.returnValue='';
          dialog.onclose=()=>{
            const pin=get('pin').value;
            const match=pin===get('repeat').value;
            dialog.querySelector('form').reset();
            if (dialog.returnValue!=='save') return;
            if (!match) return alert('PINs did not match. Please try again.');
            load({...command,pin});
          };
          dialog.showModal();
        };
        item.append(button);
      }
      get('list').append(item);
    }
    get('select').onclick = () => {
      for (const r of visible) if (r.badge_id && !r.reason) selected.add(r.badge_id);
      draw();
    };
    update();
  }
  async function load(command) {
    roster=[];
    get('list').replaceChildren();
    get('status').textContent='Checking roster…';
    get('select').disabled=get('run').disabled=true;
    try {
      const res=await fetch('api/crew-badges',{cache:'no-store',redirect:'error',...(command ? {
        method:'POST',headers:{'Content-Type':'application/json','X-MSB-People-Command':'1'},body:JSON.stringify(command)
      } : {})});
      const data=await res.json();
      if (!res.ok || !Array.isArray(data.roster)) throw Error(data.error || 'Check your People sign-in.');
      roster=data.roster;
      for (const id of selected) if (!roster.some(r=>r.badge_id===id && !r.reason)) selected.delete(id);
      get('status').textContent=roster.length+' people · '+roster.filter(r=>r.reason).length+' need review';
      get('select').disabled=false;
      draw();
      return true;
    } catch (e) {
      selected.clear();
      get('status').textContent=e.message+' Reload before retrying.';
      return false;
    }
  }
  get('search').oninput=draw;
  get('run').onclick=async () => {
    // Refresh eligibility before generating any printable pages.
    const count=selected.size;
    if (!await load() || !count) return;
    if (selected.size!==count) {
      get('status').textContent='Selection changed. Review the current badges.';
      return;
    }
    const area=get('print');
    area.replaceChildren();
    for (const r of roster.filter(r=>selected.has(r.badge_id))) {
      const badge=document.createElement('section');
      const qr=document.createElement('div');
      new QRCode(qr,{text:'MSB1:'+r.badge_id,width:360,height:360,correctLevel:QRCode.CorrectLevel.M});
      const img=new Image();
      img.src=qr.querySelector('canvas').toDataURL();
      const name=node('strong',r.person_name);
      name.append(node('small','MSB Crew · '+r.badge_id.slice(0,8)));
      badge.append(img,name);
      area.append(badge);
    }
    await Promise.all(Array.from(area.querySelectorAll('img'),img=>img.decode()));
    window.print();
  };
  window.addEventListener('afterprint',()=>get('print').replaceChildren());
  get('search').disabled=false;
  load();
})();
