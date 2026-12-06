(function () {
  'use strict';

  const chave = 'rei.cienciaPrivacidade';
  const versao = '1';
  const barra = document.getElementById('barraPrivacidade');
  const entendi = document.getElementById('entendiPrivacidade');
  const reabrir = document.getElementById('reabrirPrivacidade');
  let reconhecido = false;
  try { reconhecido = localStorage.getItem(chave) === versao; } catch {}
  barra.hidden = reconhecido;
  reabrir.hidden = false;

  entendi.addEventListener('click', () => {
    try { localStorage.setItem(chave, versao); } catch {}
    barra.hidden = true;
    document.querySelector('.hero-button').focus({ preventScroll: true });
  });
  reabrir.addEventListener('click', () => {
    barra.hidden = false;
    entendi.focus();
  });
})();
