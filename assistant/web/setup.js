const $ = (id) => document.getElementById(id);
window.setup.load().then((d) => {
  for (const p of d.providers) $('provider').add(new Option(p.name, p.id, false, p.id === d.current));
});
$('link').onclick = () => window.setup.link($('provider').value);
$('form').onsubmit = async (e) => {
  e.preventDefault();
  $('save').disabled = true;
  $('msg').textContent = '測試中…';
  const r = await window.setup.save({ id: $('provider').value, key: $('key').value });
  $('msg').textContent = r.ok ? '可以用，存好了。' : r.error;
  if (r.ok) $('key').value = '';
  $('save').disabled = r.ok;
};
