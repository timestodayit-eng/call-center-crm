// পেজ বদলানোর সময় পুরো পেজ রিলোড না করে শুধু ভেতরের অংশ বদলানো।
// এতে ডান কোনার ফোন সবসময় চালু থাকে — কল চলার সময় অন্য পেজে গেলে বা ফর্ম সেভ করলেও কল কাটে না।
(function () {
  'use strict';
  if (!window.fetch || !window.DOMParser || !history.pushState) return;

  function sameOrigin(url) {
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch (e) {
      return false;
    }
  }

  async function visit(url, init, push) {
    let res;
    try {
      res = await fetch(url, Object.assign({ credentials: 'same-origin', headers: { 'X-Partial': '1' } }, init || {}));
    } catch (e) {
      location.href = url;
      return;
    }
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const content = doc.querySelector('.app .content');
    const sidebar = doc.querySelector('.app .sidebar');
    const curContent = document.querySelector('.app .content');
    const curSidebar = document.querySelector('.app .sidebar');
    // লগইন পেজ বা অন্য কাঠামো হলে পুরো পেজই খুলি
    if (!content || !curContent) {
      if (window.CRMPhone && window.CRMPhone.busy()) {
        window.CRMPhone.toast('সেশন শেষ — কল শেষ হলে আবার লগইন করুন');
        return;
      }
      location.href = res.url || url;
      return;
    }
    curContent.replaceWith(content);
    if (sidebar && curSidebar) curSidebar.replaceWith(sidebar);
    document.title = doc.title;
    const toggle = document.getElementById('nav-toggle');
    if (toggle) toggle.checked = false;
    const finalUrl = res.url || url;
    if (push) history.pushState({ partial: true }, '', finalUrl);
    else if (finalUrl !== location.href) history.replaceState({ partial: true }, '', finalUrl);
    if (!location.hash) window.scrollTo(0, 0);
    document.dispatchEvent(new CustomEvent('crm:page'));
  }

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download') || a.dataset.full !== undefined) return;
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || !sameOrigin(a.href)) return;
    e.preventDefault();
    visit(a.href, null, true);
  });

  document.addEventListener('submit', function (e) {
    if (e.defaultPrevented) return;
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || form.dataset.full !== undefined || !sameOrigin(form.action)) return;
    const method = (form.getAttribute('method') || 'get').toLowerCase();
    // লগআউট পুরো পেজেই হোক (কল চললে আগে জিজ্ঞেস করি)
    if (form.getAttribute('action') === '/logout') {
      if (window.CRMPhone && window.CRMPhone.busy() && !confirm('কল চলছে। লগআউট করলে কল কেটে যাবে। তবুও লগআউট করবেন?')) e.preventDefault();
      return;
    }
    e.preventDefault();
    const data = new FormData(form);
    if (e.submitter && e.submitter.name) data.append(e.submitter.name, e.submitter.value);
    const params = new URLSearchParams();
    for (const [k, v] of data.entries()) if (typeof v === 'string') params.append(k, v);
    if (method === 'get') {
      const u = new URL(form.action, location.href);
      u.search = params.toString();
      visit(u.href, null, true);
    } else {
      visit(form.action, { method: 'POST', body: params, headers: { 'X-Partial': '1', 'Content-Type': 'application/x-www-form-urlencoded' } }, true);
    }
  });

  window.addEventListener('popstate', function () {
    visit(location.href, null, false);
  });

  window.addEventListener('beforeunload', function (e) {
    if (window.CRMPhone && window.CRMPhone.busy()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
})();
