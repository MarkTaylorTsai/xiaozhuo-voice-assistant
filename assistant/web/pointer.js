window.setPointer = (text, fx, fy) => {
  document.getElementById('tag').textContent = '小桌' + (text ? '：' + text : '');
  document.getElementById('all').className = (fx ? 'fx ' : '') + (fy ? 'fy' : '');
};
