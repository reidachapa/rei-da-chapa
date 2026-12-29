(function () {
  'use strict';
  const chave = 'rei.cienciaPrivacidade';
  const guia = 'rei.tutorialPedido';
  const versao = id => id === guia ? '2' : '1';
  const obter = id => document.getElementById(id);
  const aviso = obter('barraPrivacidade');
  const tutorial = obter('tutorial');
  const video = obter('videoTutorial');
  function lembrado(id) {
    try { return localStorage.getItem(id) === versao(id); } catch { return false; }
  }
  function lembrar(id) {
    try { localStorage.setItem(id, versao(id)); } catch {}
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
  let espera, rodada = 0;
  function pararVideo() {
    rodada++;
    clearTimeout(espera);
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  function falhaVideo() {
    if (!video.hasAttribute('src')) return;
    pararVideo();
    video.hidden = true;
    obter('erroTutorial').hidden = false;
    obter('verTutorial').hidden = false;
  }
  function aguardar() {
    clearTimeout(espera);
    espera = setTimeout(falhaVideo, 9000);
  }
  video.onwaiting = aguardar;
  video.onplaying = () => clearTimeout(espera);
  video.onerror = falhaVideo;
  tutorial.onclose = () => {
    lembrar(guia);
    if (video.hasAttribute('src')) pararVideo();
  };
  obter('verTutorial').onclick = async () => {
    const atual = ++rodada;
    obter('erroTutorial').hidden = true;
    aguardar();
    if (!video.hasAttribute('src')) video.src = 'tutorial.mp4?v=checkout30';
    video.currentTime = 0;
    video.hidden = false;
    tutorial.scrollTop = 0;
    obter('verTutorial').hidden = true;
    obter('pularTutorial').focus({preventScroll:true});
    try { await video.play(); }
    catch {
      if (atual === rodada) falhaVideo();
    }
  };
  video.onended = () => {
    lembrar(guia);
    obter('pularTutorial').textContent = 'Continuar';
  };
  if (!lembrado(chave)) aviso.showModal();
  else if (!lembrado(guia)) verGuia();
})();
