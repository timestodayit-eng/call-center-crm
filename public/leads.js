// লিড ফর্মের ছোট কাজ: কলের টাইমার আর "মোবাইল নাম্বারই হোয়াটসঅ্যাপ"।
// পেজ আংশিক বদলায় বলে সব কিছু document এ ধরা হয়।
(function () {
  const bn = (n) => String(n).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);
  const pad = (n) => String(n).padStart(2, '0');
  let tick = null;
  let startedAt = 0;

  function stop() {
    clearInterval(tick);
    tick = null;
  }
  // ঢাকার সময়ে "YYYY-MM-DDTHH:mm"
  const dhaka = (ms) => new Date(ms + 6 * 3600 * 1000).toISOString().slice(0, 16);

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-timer]');
    if (!btn) return;
    const box = btn.closest('[data-call-timer]');
    const clock = box.querySelector('[data-timer-clock]');
    const text = box.querySelector('[data-timer-text]');
    const startBtn = box.querySelector('[data-timer=start]');
    const endBtn = box.querySelector('[data-timer=end]');
    const form = box.closest('form');
    if (btn.dataset.timer === 'start') {
      stop();
      startedAt = Date.now();
      form.elements.call_started.value = dhaka(startedAt);
      form.elements.call_seconds.value = '';
      startBtn.disabled = true;
      endBtn.disabled = false;
      text.textContent = `কল শুরু হয়েছে ${bn(dhaka(startedAt).slice(11))} টায়`;
      tick = setInterval(() => {
        if (!document.contains(box)) return stop();
        const s = Math.floor((Date.now() - startedAt) / 1000);
        clock.textContent = bn(`${pad(Math.floor(s / 60))}:${pad(s % 60)}`);
      }, 500);
      const number = (form.elements.phone.value || '').trim();
      if (number && window.CRMPhone && window.CRMPhone.state && window.CRMPhone.state() === 'on' && !window.CRMPhone.busy()) window.CRMPhone.call(number);
    } else {
      stop();
      const s = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      form.elements.call_seconds.value = s;
      startBtn.disabled = false;
      endBtn.disabled = true;
      clock.textContent = bn(`${pad(Math.floor(s / 60))}:${pad(s % 60)}`);
      text.textContent = `কল শেষ। মোট ${bn(Math.floor(s / 60))} মিনিট ${bn(s % 60)} সেকেন্ড — লিড সেভ করলে জমা হবে`;
    }
  });

  function sync(box) {
    const form = box.closest('form');
    const from = form.elements[box.dataset.sameAs];
    const to = form.elements[box.dataset.target];
    if (box.checked) to.value = from.value;
    to.readOnly = box.checked;
  }
  document.addEventListener('change', (e) => {
    if (e.target.matches('[data-same-as]')) sync(e.target);
  });
  document.addEventListener('input', (e) => {
    const form = e.target.form;
    if (!form) return;
    const box = form.querySelector(`[data-same-as="${e.target.name}"]`);
    if (box && box.checked) sync(box);
  });
})();
