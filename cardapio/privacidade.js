(function () {
  'use strict';
  const chave = 'rei.cienciaPrivacidade';
  const guia = 'rei.tutorialPedido';
  const versao = '1';
  const obter = id => document.getElementById(id);
  const aviso = obter('barraPrivacidade');
  const tutorial = obter('tutorial');
  const video = obter('videoTutorial');
  function lembrado(id) {
    try { return localStorage.getItem(id) === versao; } catch { return false; }
  }
  function lembrar(id) {
    try { localStorage.setItem(id, versao); } catch {}
  }
  function verGuia() {
    obter('verTutorial').hidden = false;
    obter('pularTutorial').textContent = 'Pular';
    obter('erroTutorial').hidden = video.hidden = true;
    tutorial.showModal();
  }
  aviso.addEventListener('cancel', evento => evento.preventDefault());
  obter('entendiPrivacidade').onclick = () => {
    lembrar(chave);
    aviso.close();
    if (!lembrado(guia)) verGuia();
  };
  obter('reabrirPrivacidade').hidden = false;
  obter('reabrirPrivacidade').onclick = () => aviso.showModal();
  obter('reverTutorial').onclick = verGuia;
  obter('pularTutorial').onclick = () => {
    lembrar(guia);
    tutorial.close();
  };
  tutorial.onclose = () => {
    lembrar(guia);
    video.pause();
  };
  obter('verTutorial').onclick = async () => {
    if (!video.hasAttribute('src')) video.src = 'tutorial.mp4?v=617be7c284ca';
    video.currentTime = 0;
    video.hidden = false;
    tutorial.scrollTop = 0;
    obter('verTutorial').hidden = true;
    obter('pularTutorial').focus({preventScroll:true});
    try { await video.play(); }
    catch {
      video.hidden = true;
      obter('erroTutorial').hidden = false;
    }
  };
  video.onended = () => {
    lembrar(guia);
    obter('pularTutorial').textContent = 'Continuar';
  };
  if (!lembrado(chave)) aviso.showModal();
  else if (!lembrado(guia)) verGuia();
})();
