/**
 * Puente de Linky: lleva a Linky el calendario, los correos del día (solo asunto, personas y hora) y las hojas de cálculo
 * de cada persona, con el permiso de esa persona. Corre en Google Apps Script como quien lo abre.
 *
 * Dos maneras de hablar con Linky, según su dirección (la persona no elige nada):
 * - Directo: si Google alcanza a Linky por internet, el puente la llama cada minuto. Solo puede llamar a esa dirección
 *   (urlFetchWhitelist).
 * - Por el navegador: si no (Linky en una red interna o por un túnel), la página del puente vive junto a Linky en el navegador de la
 *   persona y se pasan los mensajes con postMessage. Solo habla con la dirección exacta de Linky: ni la página que la abra ni la
 *   que la incruste pueden leer u ordenar nada si no son esa dirección.
 *
 * - Linky dice qué hacer de una lista fija (hacer_). Nada de lo que llega se ejecuta como código.
 * - La llave de la persona vive en sus propiedades (UserProperties), nunca en este código.
 * - En las hojas solo cambia celdas aprobadas: revisa el límite y que nadie las cambió, escribe, compara y, si no quedó
 *   igual, lo devuelve como estaba. En el plan del área, además, inserta las filas aprobadas con el formato y las fórmulas de
 *   otra fila, y crea (copiando la pestaña modelo), renombra o borra pestañas cuando lo pide el líder.
 * - Un Excel guardado en Drive lo baja y lo sube entero, como versión nueva del mismo archivo; el cambio lo arma y lo comprueba
 *   Linky. Solo sube si Drive sigue teniendo el archivo que Linky vio (md5), y después lo baja otra vez para que Linky lo compare.
 * - De Drive busca por nombre o por ruta y trae a Linky el archivo que se le pide (un Doc o una presentación de Google, en PDF; una hoja, en Excel).
 * - En Drive (lo que la persona permitió en Linky): crea desde una plantilla, copia, mueve, renombra, comparte, sube un documento,
 *   reemplaza el contenido de un archivo (solo si sigue como Linky lo vio; Drive guarda la versión anterior) y
 *   crea carpetas. Lo que crea lleva la clave de Linky (appProperties): si la misma orden llega dos veces, devuelve lo que ya hizo.
 *   Mover y renombrar solo si el archivo sigue como Linky lo vio.
 * - Correo: lee asunto, personas, hora y etiquetas (gmail.metadata; nunca el cuerpo) y envía lo permitido (gmail.send), con la
 *   clave de Linky en una cabecera: si ya se envió, no se repite.
 */
var LINKY = 'https://linky.example.com';
var VERSION = 7;
var MAX_CELDAS = 200;
var MAX_COLUMNAS = 150;
var MAX_FILAS = 500;
var MAX_CORREOS = 200;
var MAX_EXCEL = 10 * 1024 * 1024;
var XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
var CARPETA = 'application/vnd.google-apps.folder';
var MAX_ARCHIVOS = 50;
var MAX_SUBIDA = 10 * 1024 * 1024;
// Buscar por ruta: cuántas consultas a Drive, cuántos niveles de subcarpetas y cuántos resultados.
var MAX_CONSULTAS = 60;
var MAX_HONDO = 4;
var MAX_HALLADOS = 20;
// Lo de Google se baja como Office.
var EXPORTA = {
  'application/vnd.google-apps.document': '.pdf',
  'application/vnd.google-apps.presentation': '.pdf',
  'application/vnd.google-apps.spreadsheet': '.xlsx'
};
// Una hoja de Google como Excel: cuántas celdas se leen.
var MAX_LIBRO = 300000;
// Lo que hay en una carpeta: cuántos se dicen.
var MAX_HIJOS = 100;

// ---------------------------------------------------------------------------------------------------------- entradas

/** La dirección del puente, abierta desde Linky con un código de un solo uso. */
function doGet(e) {
  // Si la persona dejó un permiso sin marcar, Google se lo vuelve a pedir aquí.
  if (ScriptApp.requireAllScopes) ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  var codigo = String((e && e.parameter && e.parameter.codigo) || '');
  var props = PropertiesService.getUserProperties();
  if (/^[\w.-]{20,200}$/.test(codigo)) {
    if (linkyEsPublica_()) {
      var r = null;
      try {
        r = pedir_('/api/puente/canje', { codigo: codigo, correo: correoMio_(), version: VERSION }, null);
      } catch (err) {
        // Google no llega a Linky: se sigue por el navegador, con el mismo código.
      }
      if (r && !r.llave) return pagina_('No se pudo conectar', r.error || 'Vuelve a Linky y pulsa «Conectar» otra vez.');
      if (r) {
        props.setProperty('llave', r.llave);
        props.deleteProperty('pausa');
        props.deleteProperty('fallos');
        if (!asegurarActivador_()) return pagina_('Falta un paso', 'Google no dejó programar el puente. Vuelve a Linky y pulsa «Conectar» otra vez.');
        dar_();
        return pagina_('Listo', 'Tu Google está conectado con Linky. Ya puedes cerrar esta pestaña.');
      }
    }
    if (props.getProperty('llave')) {
      props.deleteAllProperties();
      quitarActivadores_();
    }
    return paginaNavegador_(codigo);
  }
  if (!props.getProperty('llave')) return pagina_('Puente de Linky', 'Ábrelo desde Linky: Conectores › Google › Conectar.');
  dar_();
  return pagina_('Listo', 'Tu Google está conectado con Linky. Ya puedes cerrar esta pestaña.');
}

function correoMio_() {
  return Session.getEffectiveUser().getEmail();
}

/** ¿Es una dirección a la que Google podría llegar? Las internas, las de este equipo y los nombres sin dominio, no. */
function linkyEsPublica_() {
  var h = LINKY.replace(/^https?:\/\//, '').replace(/:\d+$/, '').toLowerCase();
  return /^https:/.test(LINKY) && h.indexOf('.') > 0 && !/\.(localhost|local|lan|internal|intranet|home|corp|test|example)$/.test(h) && !/^(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h);
}

/**
 * Lo único que la página del puente puede pedir (google.script.run), y solo se lo pide Linky: las mismas tareas de siempre, con el
 * permiso de quien tiene la página abierta. Texto a la ida y a la vuelta: google.script.run no admite cualquier objeto.
 */
function atender(tareas) {
  return JSON.stringify({ correo: correoMio_(), entregas: JSON.parse(tareas).slice(0, 20).map(hacer_) });
}

/** Corre cada minuto (activador de cada persona). Sin nada que hacer termina en uno o dos segundos. */
function vuelta() {
  var props = PropertiesService.getUserProperties();
  if (!props.getProperty('llave')) {
    quitarActivadores_();
    return;
  }
  if (Date.now() < Number(props.getProperty('pausa') || 0)) return;
  dar_();
}

// ------------------------------------------------------------------------------------------------------------ vuelta

/** Una vuelta, de a una por persona. Nunca lanza: un error aquí le llenaría el correo de avisos de Google. */
function dar_() {
  var candado = LockService.getUserLock();
  if (!candado.tryLock(10)) return true;
  var props = PropertiesService.getUserProperties();
  try {
    ciclo_(props, props.getProperty('llave'));
    if (props.getProperty('fallos')) props.deleteProperty('fallos');
    return true;
  } catch (err) {
    // Linky apagado o sin red: se espera cada vez un poco más (hasta 30 minutos).
    var fallos = Math.min(5, Number(props.getProperty('fallos') || 0) + 1);
    props.setProperty('fallos', String(fallos));
    props.setProperty('pausa', String(Date.now() + Math.min(30, Math.pow(2, fallos)) * 60000 - 30000));
    return false;
  } finally {
    candado.releaseLock();
  }
}

function ciclo_(props, llave) {
  var inicio = Date.now();
  var entregas = [];
  var r;
  for (;;) {
    r = pedir_('/api/puente/vuelta', { version: VERSION, entregas: entregas }, llave);
    if (r.revocada) {
      props.deleteAllProperties();
      quitarActivadores_();
      return;
    }
    if (!r.tareas) throw new Error('respuesta');
    // Menos de 4 minutos en total: Google corta a los 6.
    if (Date.now() - inicio > 240000) break;
    entregas = r.tareas.slice(0, 20).map(hacer_);
    if (entregas.length) continue;
    // La persona está trabajando con una hoja: se queda atento dentro del mismo minuto.
    var espera = Math.min(10, Number(r.espera) || 0) * 1000;
    if (!espera || Date.now() - inicio + espera > 50000) break;
    Utilities.sleep(espera);
  }
  if (r.pausa) props.setProperty('pausa', String(Date.now() + Math.min(600, Number(r.pausa)) * 1000));
  else if (props.getProperty('pausa')) props.deleteProperty('pausa');
}

function pedir_(ruta, cuerpo, llave) {
  var opciones = { method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true, followRedirects: false, headers: llave ? { Authorization: 'Bearer ' + llave } : {} };
  for (var intento = 0; ; intento++) {
    try {
      var r = UrlFetchApp.fetch(LINKY + ruta, opciones);
      if (r.getResponseCode() < 500 && r.getResponseCode() !== 429) return JSON.parse(r.getContentText());
    } catch (err) {
      // sin respuesta o ilegible: un solo reintento (Linky reconoce una entrega repetida)
    }
    if (intento) throw new Error('sin_respuesta');
    Utilities.sleep(1500);
  }
}

/** Una tarea de Linky. Solo existen estas. */
function hacer_(t) {
  try {
    var hacer = {
      calendario: calendario_, correo: correo_, hoja_info: hojaInfo_, hoja_leer: hojaLeer_, hoja_aplicar: hojaAplicar_, hoja_revisar: hojaRevisar_, excel_bajar: excelBajar_, excel_subir: excelSubir_, excel_restaurar: excelRestaurar_, pestana_cambiar: pestanaCambiar_,
      drive_info: driveInfo_, drive_versiones: driveVersiones_, drive_buscar: driveBuscar_, drive_copiar: driveCopiar_, drive_mover: driveMover_, drive_renombrar: driveRenombrar_, drive_compartir: driveCompartir_, drive_subir: driveSubir_, drive_carpeta: driveCarpeta_, drive_ruta: driveRuta_, drive_bajar: driveBajar_, drive_reemplazar: driveReemplazar_, correo_enviar: correoEnviar_
    }[t.tipo];
    if (!hacer) return { id: t.id, error: { clase: 'desconocida', texto: 'El puente es de una versión anterior.' } };
    return { id: t.id, datos: hacer(t) };
  } catch (err) {
    var texto = String((err && err.message) || err).slice(0, 300);
    return { id: t.id, error: { clase: (err && err.clase) || (/permiso|permission|authoriz|autoriz|scope/i.test(texto) ? 'permiso' : 'google'), texto: texto } };
  }
}

function falla_(clase, texto) {
  var e = new Error(texto);
  e.clase = clase;
  return e;
}

// -------------------------------------------------------------------------------------------------------- activador

/** Uno nuevo en cada conexión (así corre la versión publicada ahora) y fuera los anteriores. */
function asegurarActivador_() {
  for (var i = 0; i < 3; i++) {
    try {
      var viejos = ScriptApp.getProjectTriggers();
      ScriptApp.newTrigger('vuelta').timeBased().everyMinutes(1).create();
      quitarActivadores_(viejos);
      return true;
    } catch (err) {
      Utilities.sleep(500 * (i + 1));
    }
  }
  return false;
}

/** Google a veces falla al borrar un activador: se reintenta y, si queda, la siguiente vuelta lo vuelve a intentar. */
function quitarActivadores_(cuales) {
  try {
    (cuales || ScriptApp.getProjectTriggers()).forEach(function (a) {
      for (var i = 0; i < 3; i++) {
        try {
          ScriptApp.deleteTrigger(a);
          return;
        } catch (err) {
          Utilities.sleep(500 * (i + 1));
        }
      }
    });
  } catch (err) {
    // sin lista de activadores: se intenta en la siguiente vuelta
  }
}

// ------------------------------------------------------------------------------------------------------- calendario

/** Eventos entre `desde` y `hasta` (epoch en ms): lo mismo que Linky usa como evidencia, sin la descripción. */
function calendario_(t) {
  var error = null;
  if (typeof Calendar !== 'undefined') {
    try {
      return { eventos: eventosPorServicio_(t.desde, t.hasta) };
    } catch (err) {
      error = err;
    }
  }
  try {
    return { eventos: eventosPorCalendarApp_(t.desde, t.hasta) };
  } catch (err) {
    throw error || err;
  }
}

var RESPUESTA = { accepted: 'ACCEPTED', declined: 'DECLINED', tentative: 'TENTATIVE', needsAction: 'NEEDS-ACTION', YES: 'ACCEPTED', OWNER: 'ACCEPTED', NO: 'DECLINED', MAYBE: 'TENTATIVE', INVITED: 'NEEDS-ACTION' };

function enlaces_(texto) {
  var vistos = {};
  return (String(texto || '').match(/https?:\/\/[^\s<>"')\]]+/g) || []).filter(function (u) {
    if (vistos[u] || u.length > 1000) return false;
    vistos[u] = true;
    return true;
  }).slice(0, 20);
}

function eventosPorServicio_(desde, hasta) {
  var salida = [], pagina;
  do {
    var r = Calendar.Events.list('primary', {
      singleEvents: true, orderBy: 'startTime', maxResults: 250, timeMin: new Date(desde).toISOString(), timeMax: new Date(hasta).toISOString(), pageToken: pagina,
      fields: 'nextPageToken,items(id,status,eventType,summary,description,location,start,end,recurringEventId,organizer/email,attendees(self,responseStatus),hangoutLink,attachments(fileUrl,title,mimeType))'
    });
    (r.items || []).forEach(function (e) {
      var yo = (e.attendees || []).filter(function (a) { return a.self; })[0];
      if (e.status === 'cancelled' || e.eventType === 'workingLocation' || (yo && yo.responseStatus === 'declined') || !e.start) return;
      var todo = !!e.start.date;
      salida.push({
        id: e.id, titulo: e.summary || '(sin título)', todo: todo,
        inicio: todo ? e.start.date : Date.parse(e.start.dateTime), fin: todo ? e.end.date : Date.parse(e.end.dateTime),
        repite: !!e.recurringEventId, respuesta: yo ? RESPUESTA[yo.responseStatus] : undefined, organizador: e.organizer && e.organizer.email,
        asistentes: (e.attendees || []).length, meet: e.hangoutLink, lugar: e.location,
        adjuntos: (e.attachments || []).slice(0, 20).map(function (a) { return { url: a.fileUrl, titulo: a.title, tipo: a.mimeType }; }),
        enlaces: enlaces_((e.description || '') + ' ' + (e.location || ''))
      });
    });
    pagina = r.nextPageToken;
  } while (pagina && salida.length < 1000);
  return salida;
}

function eventosPorCalendarApp_(desde, hasta) {
  var calendario = CalendarApp.getDefaultCalendar(), zona = calendario.getTimeZone(), salida = [];
  var dia = function (d) { return Utilities.formatDate(d, zona, 'yyyy-MM-dd'); };
  calendario.getEvents(new Date(desde), new Date(hasta)).forEach(function (e) {
    var respuesta = RESPUESTA[String(e.getMyStatus())];
    if (respuesta === 'DECLINED') return;
    var todo = e.isAllDayEvent(), donde = e.getLocation();
    salida.push({
      id: e.getId(), titulo: e.getTitle() || '(sin título)', todo: todo,
      inicio: todo ? dia(e.getAllDayStartDate()) : e.getStartTime().getTime(), fin: todo ? dia(e.getAllDayEndDate()) : e.getEndTime().getTime(),
      repite: e.isRecurringEvent(), respuesta: respuesta, organizador: (e.getCreators() || [])[0], asistentes: e.getGuestList(true).length,
      lugar: donde, adjuntos: [], enlaces: enlaces_(e.getDescription() + ' ' + donde)
    });
  });
  return salida;
}

// ----------------------------------------------------------------------------------------------------------- correo

/**
 * Correos enviados y recibidos entre `desde` y `hasta`: asunto, personas, hora e id. Con el permiso gmail.metadata Google
 * no entrega el cuerpo ni los adjuntos, aunque el puente los pidiera.
 */
function correo_(t) {
  if (typeof Gmail === 'undefined') return { correos: correosPorGmailApp_(t.desde, t.hasta) };
  var nombres = etiquetas_();
  return { correos: correosDe_('SENT', 'enviado', t.desde, t.hasta, nombres).concat(correosDe_('INBOX', 'recibido', t.desde, t.hasta, nombres)) };
}

/** Las etiquetas de la persona por su id (las del sistema quedan como están: INBOX, IMPORTANT…). */
function etiquetas_() {
  var nombres = {};
  try {
    (Gmail.Users.Labels.list('me').labels || []).forEach(function (l) { if (l.type === 'user') nombres[l.id] = l.name; });
  } catch (err) {
    // sin etiquetas: se sigue con los correos
  }
  return nombres;
}

function personas_(texto) {
  return String(texto || '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(function (p) { return p.trim(); }).filter(String).slice(0, 20);
}

/** La lista viene de lo más nuevo a lo más viejo y sin fechas: el comienzo se busca por mitades, con pocas consultas. */
function correosDe_(etiqueta, caja, desde, hasta, nombres) {
  var cuando = function (id) { return Number(Gmail.Users.Messages.get('me', id, { format: 'minimal', fields: 'internalDate' }).internalDate); };
  var salida = [], pagina;
  for (var n = 0; n < 20; n++) {
    var r = Gmail.Users.Messages.list('me', { labelIds: [etiqueta], maxResults: 500, pageToken: pagina, fields: 'nextPageToken,messages/id' });
    var ids = (r.messages || []).map(function (m) { return m.id; });
    if (!ids.length) break;
    var bajo = 0, alto = ids.length;
    if (cuando(ids[0]) >= hasta) {
      while (bajo < alto) {
        var medio = (bajo + alto) >> 1;
        if (cuando(ids[medio]) >= hasta) bajo = medio + 1;
        else alto = medio;
      }
    }
    for (var i = bajo; i < ids.length; i++) {
      var m = Gmail.Users.Messages.get('me', ids[i], { format: 'metadata', metadataHeaders: ['Subject', 'From', 'To', 'Cc'], fields: 'id,threadId,internalDate,labelIds,payload/headers' });
      if (Number(m.internalDate) < desde || salida.length >= MAX_CORREOS) return salida;
      var h = {};
      ((m.payload && m.payload.headers) || []).forEach(function (x) { h[x.name.toLowerCase()] = x.value; });
      var etiquetas = (m.labelIds || []).map(function (l) { return (nombres || {})[l] || l; }).slice(0, 20);
      salida.push({ id: m.id, hilo: m.threadId, caja: caja, asunto: (h.subject || '').slice(0, 500), personas: caja === 'enviado' ? personas_(h.to).concat(personas_(h.cc)).slice(0, 20) : personas_(h.from), hora: Number(m.internalDate), etiquetas: etiquetas });
    }
    pagina = r.nextPageToken;
    if (!pagina) break;
  }
  return salida;
}

/** Solo si quien despliega cambió el permiso por https://mail.google.com/ y quitó el servicio Gmail. */
function correosPorGmailApp_(desde, hasta) {
  var salida = [];
  [['in:sent', 'enviado'], ['in:inbox', 'recibido']].forEach(function (c) {
    GmailApp.search(c[0] + ' after:' + Math.floor(desde / 1000) + ' before:' + Math.floor(hasta / 1000), 0, 100).forEach(function (hilo) {
      hilo.getMessages().forEach(function (m) {
        var hora = m.getDate().getTime();
        if (hora < desde || hora >= hasta || salida.length >= MAX_CORREOS) return;
        salida.push({ id: m.getId(), hilo: hilo.getId(), caja: c[1], asunto: m.getSubject().slice(0, 500), personas: c[1] === 'enviado' ? personas_(m.getTo()).concat(personas_(m.getCc())).slice(0, 20) : personas_(m.getFrom()), hora: hora });
      });
    });
  });
  return salida;
}

// ------------------------------------------------------------------------------------------------------------ hojas

function abrir_(id) {
  try {
    return SpreadsheetApp.openById(id);
  } catch (err) {
    var texto = String(err && err.message);
    if (/permission|permiso|access|acceso/i.test(texto) && !/accessing document/i.test(texto)) throw falla_('sin_permiso', 'Tu cuenta de Google no tiene acceso a esta hoja.');
    // Los archivos de Excel abiertos en Google conservan el id corto de Drive.
    if (String(id).length < 40) throw falla_('excel', 'Es un archivo de Excel, no una hoja de cálculo de Google.');
    throw falla_('no_abre', 'Google no pudo abrir esta hoja.');
  }
}

function pestana_(libro, gid) {
  var hoja = libro.getSheets().filter(function (h) { return h.getSheetId() === gid; })[0];
  if (!hoja) throw falla_('sin_pestana', 'Esa pestaña ya no existe en la hoja.');
  return hoja;
}

/** Pestañas con sus primeras filas, para reconocer los encabezados. */
function hojaInfo_(t) {
  var libro = abrir_(t.archivo);
  return {
    titulo: libro.getName(), zona: libro.getSpreadsheetTimeZone(), idioma: libro.getSpreadsheetLocale(),
    pestanas: libro.getSheets().filter(function (h) { return String(h.getType()) === 'GRID'; }).slice(0, 60).map(function (h) {
      var filas = h.getLastRow(), columnas = Math.min(MAX_COLUMNAS, h.getLastColumn());
      return { gid: h.getSheetId(), nombre: h.getName(), filas: filas, columnas: columnas, muestra: filas && columnas ? h.getRange(1, 1, Math.min(15, filas), columnas).getDisplayValues() : [] };
    })
  };
}

function plano_(v) {
  return String(v === null || v === undefined ? '' : v).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Valor de una celda en una forma que se puede comparar sin importar el idioma de la hoja. */
function valor_(v, zona) {
  if (Object.prototype.toString.call(v) === '[object Date]') {
    var texto = Utilities.formatDate(v, zona, "yyyy-MM-dd'T'HH:mm:ss");
    return { fecha: /T00:00:00$/.test(texto) ? texto.slice(0, 10) : texto };
  }
  return v === null || v === undefined ? '' : v;
}

/** Unas filas leídas de una vez: valores, textos, fórmulas y celdas combinadas. */
function leer_(hoja, fila, cuantas, zona) {
  var columnas = Math.min(MAX_COLUMNAS, Math.max(1, hoja.getLastColumn()));
  var rango = hoja.getRange(fila, 1, cuantas, columnas);
  var crudos = rango.getValues(), textos = rango.getDisplayValues(), formulas = rango.getFormulas();
  var combinadas = {};
  rango.getMergedRanges().forEach(function (m) {
    for (var f = m.getRow(); f < m.getRow() + m.getNumRows(); f++)
      for (var c = m.getColumn(); c < m.getColumn() + m.getNumColumns(); c++) combinadas[f + ':' + c] = { f: m.getRow(), c: m.getColumn(), a1: m.getA1Notation() };
  });
  return { columnas: columnas, textos: textos, formulas: formulas, combinadas: combinadas, valores: crudos.map(function (r) { return r.map(function (v) { return valor_(v, zona); }); }) };
}

/** Huella de una fila sin sus fórmulas: si se movió o alguien la cambió, es otra. */
function huella_(d, i) {
  var partes = d.valores[i].map(function (v, c) { return d.formulas[i][c] ? '' : v; });
  while (partes.length && partes[partes.length - 1] === '') partes.pop();
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(partes), Utilities.Charset.UTF_8)).slice(0, 22);
}

function encabezados_(hoja, encabezado) {
  return encabezado ? hoja.getRange(encabezado, 1, 1, Math.min(MAX_COLUMNAS, Math.max(1, hoja.getLastColumn()))).getDisplayValues()[0] : [];
}

/** La fila de encima de los títulos (los meses sobre las semanas): lo de una celda combinada vale para todas sus columnas. */
function arriba_(hoja, encabezado, zona) {
  if (!(encabezado > 1)) return [];
  var d = leer_(hoja, encabezado - 1, 1, zona);
  return d.textos[0].map(function (texto, i) {
    var m = d.combinadas[(encabezado - 1) + ':' + (i + 1)];
    return m && m.f === encabezado - 1 ? d.textos[0][m.c - 1] : texto;
  });
}

/**
 * Qué filas puede tocar la persona. `limite`: { tipo: 'todo' } o { tipo: 'filas', columna, valor } (las que en esa columna
 * tienen su valor; en una celda combinada vale el de la primera).
 */
function permiso_(hoja, limite, encabezado) {
  if (limite.tipo === 'todo') return { puede: function () { return true; }, columna: 0 };
  if (limite.tipo !== 'filas') throw falla_('limite', 'Límite desconocido.');
  var columna = encabezados_(hoja, encabezado).map(plano_).indexOf(plano_(limite.columna)) + 1;
  if (!columna) throw falla_('limite', 'Ya no existe la columna «' + limite.columna + '» que dice de quién es cada fila.');
  var ultima = Math.max(hoja.getLastRow(), encabezado + 1), rango = hoja.getRange(1, columna, ultima, 1);
  var duenos = rango.getDisplayValues().map(function (r) { return r[0]; });
  rango.getMergedRanges().forEach(function (m) {
    for (var f = m.getRow(); f < m.getRow() + m.getNumRows() && f <= ultima; f++) duenos[f - 1] = m.getDisplayValue();
  });
  return { puede: function (f) { return f > encabezado && plano_(duenos[f - 1]) === plano_(limite.valor); }, columna: columna, valor: limite.valor };
}

/** Filas sueltas en tramos seguidos: menos llamadas a Google. */
function tramos_(filas) {
  var salida = [];
  filas.slice().sort(function (a, b) { return a - b; }).forEach(function (f) {
    var u = salida[salida.length - 1];
    if (u && f <= u.desde + u.cuantas) u.cuantas = Math.max(u.cuantas, f - u.desde + 1);
    else salida.push({ desde: f, cuantas: 1 });
  });
  return salida;
}

/** Lee las filas pedidas (`filas`) o, desde `desde`, las que la persona puede ver y contienen lo que busca. */
function hojaLeer_(t) {
  var libro = abrir_(t.archivo), hoja = pestana_(libro, t.gid), zona = libro.getSpreadsheetTimeZone();
  var permiso = permiso_(hoja, t.limite, t.encabezado), ultima = hoja.getLastRow(), maxima = hoja.getMaxRows();
  var quiero = [], hayMas = false;
  if (t.filas) quiero = t.filas.filter(function (f) { return f >= 1 && f <= maxima; }).slice(0, MAX_FILAS);
  else {
    var palabras = plano_(t.buscar).split(' ').filter(String);
    var textos = palabras.length && ultima ? hoja.getRange(1, 1, ultima, Math.min(MAX_COLUMNAS, hoja.getLastColumn())).getDisplayValues() : [];
    for (var f = Math.max(t.desde || 1, t.encabezado + 1); f <= ultima; f++) {
      if (!permiso.puede(f)) continue;
      var linea = palabras.length ? plano_(textos[f - 1].join(' ')) : '';
      if (!palabras.every(function (p) { return linea.indexOf(p) >= 0; })) continue;
      if (quiero.length >= Math.min(MAX_FILAS, t.cantidad || 100)) { hayMas = true; break; }
      quiero.push(f);
    }
  }
  var filas = [];
  tramos_(quiero).forEach(function (x) {
    var d = leer_(hoja, x.desde, x.cuantas, zona), rango = hoja.getRange(x.desde, 1, x.cuantas, d.columnas);
    var fondos = rango.getBackgrounds(), pesos = rango.getFontWeights();
    for (var i = 0; i < x.cuantas; i++) {
      var n = x.desde + i, vacia = d.valores[i].every(function (v) { return v === ''; });
      if (!permiso.puede(n) && !vacia) { filas.push({ n: n, ajena: true }); continue; }
      var fila = { n: n, h: huella_(d, i), v: d.valores[i], t: {}, f: {}, m: {}, e: {} };
      for (var c = 0; c < d.columnas; c++) {
        var seVe = aspecto_(fondos[i][c], pesos[i][c]);
        if (seVe) fila.e[c + 1] = seVe;
        if (d.textos[i][c] !== String(d.valores[i][c])) fila.t[c + 1] = d.textos[i][c];
        if (d.formulas[i][c]) fila.f[c + 1] = d.formulas[i][c];
        var m = d.combinadas[n + ':' + (c + 1)];
        if (m && (m.f !== n || m.c !== c + 1)) fila.m[c + 1] = m.a1;
      }
      filas.push(fila);
    }
  });
  return { arriba: arriba_(hoja, t.encabezado, zona), leyenda: leyenda_(hoja), protegidas: t.filas ? protegidas_(hoja) : undefined, titulo: libro.getName(), pestana: hoja.getName(), zona: zona, idioma: libro.getSpreadsheetLocale(), encabezados: encabezados_(hoja, t.encabezado), filas: filas, ultima: ultima, maxima: maxima, columnas: hoja.getMaxColumns(), hayMas: hayMas };
}

/** Cómo se ve una celda: su fondo («B7B7B7») y «*» si va en negrita. Blanco y sin negrita: nada. */
function aspecto_(fondo, peso) {
  var hex = String(fondo || '').replace('#', '').toUpperCase();
  return (/^[0-9A-F]{6}$/.test(hex) && hex !== 'FFFFFF' ? hex : '') + (peso === 'bold' ? '*' : '');
}

/** El color que el formato condicional pone a un valor exacto. */
function leyenda_(hoja) {
  try {
    var salida = [];
    hoja.getConditionalFormatRules().forEach(function (regla) {
      var cond = regla.getBooleanCondition();
      if (!cond || !/^(NUMBER_EQUAL_TO|TEXT_EQUAL_TO)$/.test(String(cond.getCriteriaType()))) return;
      var fondo = aspecto_(cond.getBackground(), ''), valor = String(cond.getCriteriaValues()[0]);
      if (fondo && valor.length <= 40) regla.getRanges().forEach(function (r) { salida.push({ valor: valor, fondo: fondo, rango: r.getA1Notation() }); });
    });
    return salida.slice(0, 300);
  } catch (err) { return []; }
}

/** Lo que el dueño de la hoja protegió y esta persona no puede cambiar: cada zona, con lo que dejó libre dentro. */
function protegidas_(hoja) {
  var zona = function (r) { return { f: r.getRow(), c: r.getColumn(), h: r.getNumRows(), w: r.getNumColumns() }; };
  try {
    return hoja.getProtections(SpreadsheetApp.ProtectionType.SHEET).concat(hoja.getProtections(SpreadsheetApp.ProtectionType.RANGE)).filter(function (p) { return !p.isWarningOnly() && !p.canEdit(); }).slice(0, 200).map(function (p) {
      var z = zona(p.getRange());
      z.libres = p.getUnprotectedRanges().slice(0, 200).map(zona);
      return z;
    });
  } catch (err) { return undefined; } // Sin poder verlas, Google las hace valer al escribir.
}

var ERROR_FORMULA = /^#(¡|¿)?(ERROR|NAME|NOMBRE|REF|N\/A|VALUE|VALOR|DIV|NUM)/i;
// Una fórmula que ya usan las demás filas puede dar esto mientras no hay datos (un hito sin tareas divide por cero): no está mal escrita.
var ERROR_COPIADA = /^#(¡|¿)?(ERROR|NAME|NOMBRE|REF)/i;

function igual_(d, i, c, x) {
  if (x.tipo === 'formula') return !!d.formulas[i][c - 1] && !(x.copiada ? ERROR_COPIADA : ERROR_FORMULA).test(d.textos[i][c - 1]);
  return !d.formulas[i][c - 1] && JSON.stringify(d.valores[i][c - 1]) === JSON.stringify(x.valor);
}

/** El valor exacto que tenía: con su fórmula si la había. */
function era_(d, i, c, antes) {
  if ((d.formulas[i][c - 1] || '') !== (antes.formula || '')) return false;
  return !!antes.formula || JSON.stringify(d.valores[i][c - 1]) === JSON.stringify(antes.valor);
}

function escribir_(celda, x, zona) {
  if (x.tipo === 'formula') celda.setFormula(x.valor);
  else if (x.tipo === 'fecha') celda.setValue(Utilities.parseDate(x.valor.fecha, zona, x.valor.fecha.length > 10 ? "yyyy-MM-dd'T'HH:mm:ss" : 'yyyy-MM-dd'));
  else if (x.tipo === 'numero' || x.tipo === 'si_no') celda.setValue(x.valor);
  else if (x.tipo === 'vacio') celda.clearContent();
  // Un texto que Google tomaría por fórmula, número o fecha se escribe como texto (el apóstrofo no se ve).
  else celda.setValue(/^\s*['=+\-@\d$€%(.,]|^\s*(true|false|verdadero|falso)\s*$/i.test(x.valor) ? "'" + x.valor : x.valor);
}

function celda_(x) {
  var letras = '', c = x.c;
  while (c > 0) { letras = String.fromCharCode(65 + ((c - 1) % 26)) + letras; c = Math.floor((c - 1) / 26); }
  return letras + x.f;
}

/** Celdas que no están como dice `lado` (antes o despues). */
function distintas_(hoja, celdas, zona, lado) {
  var mal = [];
  tramos_(celdas.map(function (x) { return x.f; })).forEach(function (r) {
    var d = leer_(hoja, r.desde, r.cuantas, zona);
    celdas.forEach(function (x) {
      if (x.f < r.desde || x.f >= r.desde + r.cuantas) return;
      var i = x.f - r.desde;
      var bien = x.c > d.columnas ? x[lado].valor === '' && !x[lado].formula : lado === 'antes' ? era_(d, i, x.c, x.antes) : igual_(d, i, x.c, x.despues);
      if (!bien) mal.push(celda_(x));
    });
  });
  return mal;
}

/** Escribe las celdas aprobadas. Todo o nada: si algo no queda como se aprobó, se devuelve lo que había. */
function hojaAplicar_(t) {
  var insertar = t.insertar || [], borrar = t.borrar || [], estilos = t.estilos || [];
  if ((!t.celdas.length && !insertar.length && !borrar.length && !estilos.length) || t.celdas.length > MAX_CELDAS) throw falla_('limite', 'Demasiadas celdas para un solo cambio.');
  var candado = LockService.getScriptLock(); // común a todas las personas: dos no escriben a la vez
  if (!candado.tryLock(20000)) throw falla_('ocupada', 'Otra persona está escribiendo. No se cambió nada.');
  try {
    var libro = abrir_(t.archivo), hoja = pestana_(libro, t.gid), zona = libro.getSpreadsheetTimeZone();
    var permiso = permiso_(hoja, t.limite, t.encabezado), titulos = encabezados_(hoja, t.encabezado);
    if (Object.keys(t.titulos || {}).some(function (c) { return (titulos[c - 1] || '') !== t.titulos[c]; })) return { estado: 'cambio', motivo: 'Las columnas de la hoja cambiaron de lugar o de nombre.' };
    var encima = Object.keys(t.arriba || {}), arriba = encima.length ? arriba_(hoja, t.encabezado, zona) : [];
    if (encima.some(function (c) { return (arriba[c - 1] || '') !== t.arriba[c]; })) return { estado: 'cambio', motivo: 'Lo que va encima de los títulos (como el mes) cambió.' };
    var leidas = {}, cambio = [];
    var filas = t.celdas.map(function (x) { return x.f; }).concat(Object.keys(t.huellas || {}).map(Number));
    tramos_(filas).forEach(function (r) {
      if (r.desde + r.cuantas - 1 > hoja.getMaxRows()) throw falla_('limite', 'La fila no existe en la hoja.');
      var d = leer_(hoja, r.desde, r.cuantas, zona);
      for (var i = 0; i < r.cuantas; i++) leidas[r.desde + i] = { d: d, i: i };
    });
    t.celdas.forEach(function (x) {
      var l = leidas[x.f], vacia = l.d.valores[l.i].every(function (v) { return v === ''; });
      // Una fila vacía solo pasa a ser de la persona si el mismo cambio la pone a su nombre.
      var laToma = vacia && t.celdas.some(function (y) { return y.f === x.f && y.c === permiso.columna && plano_(y.despues.valor) === plano_(permiso.valor); });
      if (x.f <= t.encabezado || x.c < 1 || x.c > Math.min(MAX_COLUMNAS, hoja.getMaxColumns()) || !(permiso.puede(x.f) || laToma)) throw falla_('limite', 'La celda ' + celda_(x) + ' está fuera de lo que esta persona puede cambiar.');
      var m = l.d.combinadas[x.f + ':' + x.c];
      if (m && (m.f !== x.f || m.c !== x.c)) throw falla_('limite', 'La celda ' + celda_(x) + ' está combinada (' + m.a1 + ').');
      if ((l.d.formulas[l.i][x.c - 1] || x.despues.tipo === 'formula') && !t.formulas) throw falla_('limite', 'La celda ' + celda_(x) + ' tiene una fórmula.');
      if (huella_(l.d, l.i) !== t.huellas[x.f] || (x.c <= l.d.columnas && !era_(l.d, l.i, x.c, x.antes))) cambio.push(celda_(x));
    });
    // Las filas que se comprobaron sin cambiarlas (la de la Task, por ejemplo) también deben seguir igual.
    Object.keys(t.huellas || {}).forEach(function (f) {
      var l = leidas[f];
      if (l && huella_(l.d, l.i) !== t.huellas[f] && cambio.indexOf('fila ' + f) < 0) cambio.push('fila ' + f);
    });
    if (cambio.length) return { estado: 'cambio', motivo: 'Alguien cambió la hoja después de la vista previa.', celdas: cambio };
    borrar.concat(estilos.map(function (x) { return x.f; })).forEach(function (f) {
      var l = leidas[f], vacia = l && l.d.valores[l.i].every(function (v) { return v === ''; });
      if (f <= t.encabezado || f > hoja.getMaxRows() || !(permiso.puede(f) || vacia)) throw falla_('limite', 'La fila ' + f + ' está fuera de lo que esta persona puede cambiar.');
    });
    insertar.forEach(function (x) {
      [x.despues].concat(x.filas.map(function (y) { return y.como; })).forEach(function (f) {
        if (f === x.despues && f === t.encabezado) return; // justo debajo de los títulos
        if (f <= t.encabezado || f > hoja.getMaxRows() || !permiso.puede(f)) throw falla_('limite', 'La fila ' + f + ' está fuera de lo que esta persona puede cambiar.');
      });
    });

    var escritas = [], motivo = '';
    try {
      t.celdas.forEach(function (x) {
        escritas.push(x);
        escribir_(hoja.getRange(x.f, x.c), x.despues, zona);
      });
      SpreadsheetApp.flush();
    } catch (err) {
      motivo = String((err && err.message) || err).slice(0, 300);
    }
    var mal = motivo ? [] : distintas_(hoja, t.celdas, zona, 'despues');
    if (!motivo && !mal.length) {
      if (!insertar.length) return terminar_(hoja, insertar, borrar, estilos);
      // Las filas nuevas, de abajo hacia arriba; si algo no queda como se aprobó, se quitan y las celdas vuelven a como estaban.
      var hechas = [];
      try {
        insertar.forEach(function (x) { insertar_(hoja, x, zona); hechas.push(x); });
        SpreadsheetApp.flush();
      } catch (err) {
        motivo = String((err && err.message) || err).slice(0, 300);
      }
      var nuevas = motivo ? [] : nuevasDistintas_(hoja, insertar, zona);
      if (!motivo && !nuevas.length) return terminar_(hoja, insertar, borrar, estilos);
      hechas.slice().reverse().forEach(function (x) {
        try {
          hoja.deleteRows(x.despues + 1, x.filas.length);
        } catch (err) {
          // se comprueba abajo
        }
      });
      SpreadsheetApp.flush();
      if (!motivo) motivo = 'Google guardó otra cosa en las filas nuevas (' + nuevas.slice(0, 5).join(', ') + ').';
    }
    escritas.forEach(function (x) {
      try {
        escribir_(hoja.getRange(x.f, x.c), x.antes.formula ? { tipo: 'formula', valor: x.antes.formula } : x.antes, zona);
        SpreadsheetApp.flush();
      } catch (err) {
        // se comprueba abajo
      }
    });
    // Si ni lo que había se puede confirmar, Linky lo trata como incierto.
    if (distintas_(hoja, escritas, zona, 'antes').length) return { estado: 'incierta', motivo: motivo };
    return { estado: 'rechazada', motivo: motivo || 'Google guardó otro valor, o la fórmula da error, en ' + mal.join(', ') + '.', celdas: mal };
  } finally {
    candado.releaseLock();
  }
}

/**
 * Lo último, cuando lo escrito ya está comprobado: el formato y, al final, las filas que se borran (de abajo hacia arriba), con el
 * número que tienen después de agregar las nuevas. Si algo falla a mitad, no se adivina: lo mira la persona.
 */
function terminar_(hoja, insertar, borrar, estilos) {
  var ahora = function (f) { return f + insertar.reduce(function (n, x) { return n + (x.despues < f ? x.filas.length : 0); }, 0); };
  try {
    estilos.forEach(function (x) { vestir_(hoja, hoja.getRange(ahora(x.f), x.c), x, x.de && { f: ahora(x.de.f), c: x.de.c }); });
    borrar.map(ahora).sort(function (a, b) { return b - a; }).forEach(function (f) { hoja.deleteRows(f, 1); });
    SpreadsheetApp.flush();
    return { estado: 'hecha' };
  } catch (err) {
    return { estado: 'incierta', motivo: 'Google no terminó de ' + (borrar.length ? 'borrar las filas' : 'cambiar el formato') + ': ' + String((err && err.message) || err).slice(0, 200) };
  }
}

/** El formato de una celda: el de otra y, encima, fondo, negrita o color de letra. */
function vestir_(hoja, celda, x, de) {
  if (de && (de.f !== celda.getRow() || de.c !== celda.getColumn())) hoja.getRange(de.f, de.c).copyTo(celda, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  if (x.fondo !== undefined) celda.setBackground(x.fondo ? '#' + x.fondo : null);
  if (x.negrita !== undefined) celda.setFontWeight(x.negrita ? 'bold' : 'normal');
  if (x.letra) celda.setFontColor('#' + x.letra);
}

/** Filas nuevas después de `despues`, con el formato y las fórmulas de su fila modelo, y las fórmulas que deben crecer. */
function insertar_(hoja, x, zona) {
  var at = x.despues + 1, n = x.filas.length, columnas = Math.min(MAX_COLUMNAS, hoja.getMaxColumns());
  hoja.insertRowsAfter(x.despues, n);
  x.filas.forEach(function (fila, i) {
    var modelo = fila.comoAhora >= at ? fila.comoAhora + n : fila.comoAhora;
    hoja.getRange(modelo, 1, 1, columnas).copyTo(hoja.getRange(at + i, 1, 1, columnas), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    Object.keys(fila.formulas || {}).forEach(function (c) { hoja.getRange(at + i, Number(c)).setFormula(fila.formulas[c]); });
    Object.keys(fila.estilos || {}).forEach(function (c) {
      var x = fila.estilos[c];
      vestir_(hoja, hoja.getRange(at + i, Number(c)), x, x.de && { f: x.de.f >= at ? x.de.f + n : x.de.f, c: x.de.c });
    });
    Object.keys(fila.valores || {}).forEach(function (c) { escribir_(hoja.getRange(at + i, Number(c)), fila.valores[c], zona); });
  });
  (x.extender || []).forEach(function (e) { hoja.getRange(e.f, e.c).setFormula(e.formula); });
}

/** Celdas de las filas nuevas que no dicen lo aprobado, donde quedaron (las de arriba corrieron a las de abajo). */
function nuevasDistintas_(hoja, insertar, zona) {
  var mal = [];
  insertar.forEach(function (x, k) {
    var arriba = insertar.slice(k + 1).reduce(function (n, y) { return n + y.filas.length; }, 0);
    var desde = x.despues + 1 + arriba, d = leer_(hoja, desde, x.filas.length, zona);
    x.filas.forEach(function (fila, i) {
      Object.keys(fila.valores || {}).forEach(function (c) { if (!igual_(d, i, Number(c), fila.valores[c])) mal.push(celda_({ f: desde + i, c: Number(c) })); });
      Object.keys(fila.formulas || {}).forEach(function (c) { if (!igual_(d, i, Number(c), { tipo: 'formula', copiada: true })) mal.push(celda_({ f: desde + i, c: Number(c) })); });
    });
  });
  return mal;
}

/** Solo el líder, en la hoja del plan del área: crea una pestaña copiando la modelo, la renombra o la borra. Nada más. */
function pestanaCambiar_(t) {
  var candado = LockService.getScriptLock();
  if (!candado.tryLock(20000)) throw falla_('ocupada', 'Otra persona está escribiendo. No se cambió nada.');
  try {
    var libro = abrir_(t.archivo), nombre = String(t.nombre || '');
    var otra = function () { return nombre && libro.getSheets().some(function (h) { return plano_(h.getName()) === plano_(nombre); }); };
    if (t.accion === 'copiar') {
      var modelo = pestana_(libro, t.modelo);
      if (modelo.getName() !== t.antes) throw falla_('limite', 'La pestaña modelo ahora se llama «' + modelo.getName() + '».');
      if (otra()) throw falla_('limite', 'Ya hay una pestaña «' + nombre + '».');
      var nueva = modelo.copyTo(libro).setName(nombre);
      return { gid: nueva.getSheetId(), nombre: nueva.getName() };
    }
    var hoja = pestana_(libro, t.gid);
    if (hoja.getName() !== t.antes) throw falla_('limite', 'La pestaña ahora se llama «' + hoja.getName() + '».');
    if (t.accion === 'renombrar') {
      if (otra()) throw falla_('limite', 'Ya hay una pestaña «' + nombre + '».');
      hoja.setName(nombre);
      return { gid: t.gid, nombre: hoja.getName() };
    }
    if (t.accion === 'borrar') {
      libro.deleteSheet(hoja);
      return { gid: t.gid, nombre: t.antes, borrada: true };
    }
    throw falla_('limite', 'Acción desconocida.');
  } finally {
    candado.releaseLock();
  }
}

/** Sin escribir: cómo quedó un cambio cuya respuesta no llegó a Linky. */
function hojaRevisar_(t) {
  // Con filas nuevas, borradas o con otro formato, las celdas pudieron correrse: lo mira la persona.
  if ((t.insertar || []).concat(t.borrar || [], t.estilos || []).length) return { estado: 'distinta' };
  var libro = abrir_(t.archivo), hoja = pestana_(libro, t.gid), zona = libro.getSpreadsheetTimeZone();
  if (!distintas_(hoja, t.celdas, zona, 'despues').length) return { estado: 'hecha' };
  if (!distintas_(hoja, t.celdas, zona, 'antes').length) return { estado: 'sin_aplicar' };
  return { estado: 'distinta' };
}

// ------------------------------------------------------------------------------------------------------ Excel en Drive

function md5_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, bytes).map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

/** Lo que Linky necesita saber del archivo: si es un Excel, su versión (md5 y revisión), quién lo guardó y si se puede editar. */
function excelMeta_(id) {
  if (typeof Drive === 'undefined') throw falla_('sin_drive', 'Al puente le falta el servicio de Drive: quien administra Linky debe publicar la versión nueva.');
  var m;
  try {
    m = Drive.Files.get(id, { supportsAllDrives: true, fields: 'name,mimeType,md5Checksum,size,headRevisionId,modifiedTime,capabilities/canEdit,lastModifyingUser/displayName' });
  } catch (err) {
    var texto = String(err && err.message);
    if (/insufficient|scope|permiso de google drive/i.test(texto)) throw falla_('permiso', 'Falta el permiso de Google Drive: pulsa Volver a conectar Google y acepta.');
    if (/not found|no se encontr|permission|permiso|access|acceso/i.test(texto)) throw falla_('sin_permiso', 'Tu cuenta de Google no tiene acceso a este archivo.');
    throw falla_('no_abre', 'Google no pudo abrir este archivo.');
  }
  if (m.mimeType === 'application/vnd.google-apps.spreadsheet') throw falla_('es_hoja', 'Es una hoja de cálculo de Google.');
  if (m.mimeType !== XLSX) throw falla_('no_excel', 'Solo se editan archivos de Excel .xlsx.');
  if (Number(m.size) > MAX_EXCEL) throw falla_('pesado', 'El archivo pesa más de 10 MB: Linky no lo edita por el puente.');
  return {
    nombre: m.name, md5: m.md5Checksum, revision: m.headRevisionId, modificado: m.modifiedTime, tamano: Number(m.size),
    quien: m.lastModifyingUser && m.lastModifyingUser.displayName, puedeEditar: !!(m.capabilities && m.capabilities.canEdit)
  };
}

/** El archivo y su versión. Si Linky ya tiene esa versión (`conocida`), solo la versión. */
function excelBajar_(t) {
  for (var i = 0; ; i++) {
    var meta = excelMeta_(t.archivo);
    if (t.conocida && t.conocida === meta.md5) return { meta: meta, igual: true };
    var bytes = DriveApp.getFileById(t.archivo).getBlob().getBytes();
    // Alguien lo guardó entre las dos lecturas: se lee otra vez.
    if (md5_(bytes) === meta.md5) return { meta: meta, contenido: Utilities.base64Encode(bytes) };
    if (i) throw falla_('google', 'El archivo cambió mientras se leía. Intenta de nuevo.');
  }
}

/** Sube `contenido` como versión nueva del mismo archivo solo si Drive aún tiene la que vio Linky (`base`). */
function subir_(t, base) {
  if (!t.contenido) throw falla_('limite', 'Falta el archivo por subir.');
  var bytes = Utilities.base64Decode(t.contenido);
  if (md5_(bytes) !== t.md5) throw falla_('limite', 'El archivo llegó incompleto al puente. No se subió nada.');
  var candado = LockService.getScriptLock(); // común a todas las personas: dos no suben a la vez
  if (!candado.tryLock(20000)) throw falla_('ocupada', 'Otra persona está guardando este archivo. No se cambió nada.');
  try {
    var antes = excelMeta_(t.archivo);
    if (antes.md5 !== base) return { estado: 'cambio', meta: antes };
    if (!antes.puedeEditar) throw falla_('sin_permiso', 'Tu cuenta de Google puede ver este archivo, pero no editarlo.');
    var r = Drive.Files.update({}, t.archivo, Utilities.newBlob(bytes, XLSX, antes.nombre), { supportsAllDrives: true, fields: 'md5Checksum,headRevisionId' });
    return { estado: 'subida', subida: { md5: r.md5Checksum, revision: r.headRevisionId } };
  } finally {
    candado.releaseLock();
  }
}

/** Sube el archivo que armó Linky y lo baja otra vez, para que Linky compare lo que quedó con lo aprobado. */
function excelSubir_(t) {
  var r = subir_(t, t.base);
  if (r.estado !== 'subida') return r;
  var ahora = excelBajar_({ archivo: t.archivo });
  return { estado: 'subida', subida: r.subida, meta: ahora.meta, contenido: ahora.contenido };
}

/** Vuelve a dejar la versión anterior (la que manda Linky), solo si lo último sigue siendo lo que subió Linky (`si`). */
function excelRestaurar_(t) {
  var r = subir_(t, t.si);
  return { estado: r.estado === 'subida' ? 'restaurada' : 'cambio', meta: r.estado === 'subida' ? excelMeta_(t.archivo) : r.meta };
}

// ------------------------------------------------------------------------------------------------------------- Drive

var CAMPOS = 'id,name,mimeType,md5Checksum,size,parents,webViewLink,modifiedTime,version,trashed,ownedByMe,driveId,owners(displayName,emailAddress),capabilities(canEdit,canShare,canAddChildren,canCopy),lastModifyingUser/displayName,appProperties';
var ROL = { lector: 'reader', comentador: 'commenter', editor: 'writer' };
var NIVEL = { reader: 1, commenter: 2, writer: 3, fileOrganizer: 4, organizer: 4, owner: 5 };

function sinDrive_() {
  if (typeof Drive === 'undefined') throw falla_('sin_drive', 'Al puente le falta el servicio de Drive: quien administra Linky debe publicar la versión nueva.');
}

/** Lo que Linky necesita de un archivo o carpeta. */
function metaDe_(id) {
  sinDrive_();
  try {
    var m = Drive.Files.get(id, { supportsAllDrives: true, fields: CAMPOS });
  } catch (err) {
    var texto = String(err && err.message);
    if (/insufficient|scope/i.test(texto)) throw falla_('permiso', 'Falta el permiso de Google Drive: pulsa Volver a conectar Google y acepta.');
    if (/not found|no se encontr|permission|permiso|access|acceso/i.test(texto)) throw falla_('sin_permiso', 'Tu cuenta de Google no tiene acceso a ese archivo o carpeta.');
    throw falla_('no_abre', 'Google no pudo abrir ese archivo.');
  }
  if (m.trashed) throw falla_('sin_permiso', 'Ese archivo está en la papelera.');
  return m;
}

function archivo_(m, extra) {
  var c = m.capabilities || {};
  var r = {
    id: m.id, nombre: m.name, tipo: m.mimeType, carpeta: m.mimeType === CARPETA, enlace: m.webViewLink || ('https://drive.google.com/open?id=' + m.id), padres: (m.parents || []).slice(0, 10),
    version: Number(m.version) || 0, modificado: m.modifiedTime || '', quien: m.lastModifyingUser && m.lastModifyingUser.displayName,
    puedeEditar: !!c.canEdit, puedeCompartir: !!c.canShare, puedeAgregar: !!c.canAddChildren
  };
  if (c.canCopy !== undefined) r.puedeCopiar = !!c.canCopy;
  // De quién es: de la persona, de quien se lo compartió o de una unidad compartida.
  if (m.driveId) r.unidad = true;
  else if (m.ownedByMe !== undefined) r.propio = !!m.ownedByMe;
  if (!m.ownedByMe && (m.owners || [])[0]) r.dueno = m.owners[0].displayName || m.owners[0].emailAddress;
  if (m.md5Checksum) r.md5 = m.md5Checksum;
  if (m.size !== undefined) r.tamano = Number(m.size);
  Object.keys(extra || {}).forEach(function (k) { r[k] = extra[k]; });
  return r;
}

function driveInfo_(t) {
  var m = metaDe_(t.archivo), extra = t.ruta ? { ruta: rutaDe_(m, {}), acceso: accesoDe_(t.archivo) } : {};
  return archivo_(m, t.contenido ? conHijos_(m, extra) : extra);
}

/** Si es una carpeta, lo que tiene (`hayMas`: tiene más de lo que se trae). */
function conHijos_(m, extra) {
  if (m.mimeType !== CARPETA) return extra;
  var r = Drive.Files.list({ q: "'" + q_(m.id) + "' in parents and trashed = false", pageSize: MAX_HIJOS, orderBy: 'folder,name_natural', supportsAllDrives: true, includeItemsFromAllDrives: true, fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink)' });
  extra.hijos = (r.files || []).map(function (x) { return { nombre: x.name, tipo: x.mimeType, carpeta: x.mimeType === CARPETA, enlace: x.webViewLink || ('https://drive.google.com/open?id=' + x.id), modificado: x.modifiedTime || '' }; });
  if (r.nextPageToken) extra.hayMas = true;
  return extra;
}

/** Quién lo puede ver: correos, dominios o cualquiera con el enlace. Sin poder leerlo, nada: Linky lo trata como abierto. */
function accesoDe_(id) {
  var todos = [], pagina;
  try {
    do {
      var r = Drive.Permissions.list(id, { supportsAllDrives: true, pageSize: 100, pageToken: pagina, fields: 'nextPageToken,permissions(emailAddress,domain,type)' });
      todos = todos.concat(r.permissions || []);
      pagina = r.nextPageToken;
    } while (pagina && todos.length < 500);
  } catch (err) { return undefined; }
  if (pagina) return undefined;
  return todos.map(function (p) { return p.type === 'anyone' ? '*' : String(p.emailAddress || p.domain || '*').toLowerCase(); });
}

/** Las carpetas donde está (hasta 6 hacia arriba, las que la persona puede ver). */
function rutaDe_(m, vistas) {
  var nombres = [], id = (m.parents || [])[0];
  for (var i = 0; id && i < 6; i++) {
    if (!vistas[id]) {
      try { vistas[id] = Drive.Files.get(id, { supportsAllDrives: true, fields: 'name,parents' }); } catch (err) { break; }
    }
    nombres.unshift(vistas[id].name);
    id = (vistas[id].parents || [])[0];
  }
  return nombres.join(' / ');
}

// ---- buscar por nombre o por ruta

/** Sin tildes, mayúsculas ni espacios de más. */
function llano_(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').replace(/ ?([-_]) ?/g, '$1').trim();
}

var VACIAS = ' de del la las el los lo y e o u en a al mi mis tu su sus un una unos unas para por con que '.split(' ');

/** La extensión de un nombre («.docx»), o nada. */
function extension_(s) {
  return (/\.[a-z][a-z0-9]{1,4}$/i.exec(String(s).trim()) || [''])[0].toLowerCase();
}

/** Las palabras que dicen algo, sin la extensión («informe de avance.docx»: informe, avance); si no queda ninguna, todas. */
function palabras_(s) {
  var todas = String(s).trim().replace(/\.[a-z][a-z0-9]{1,4}$/i, '').normalize('NFC').split(/[^0-9A-Za-zÀ-ÿ]+/).filter(function (x) { return x; });
  var utiles = todas.filter(function (x) { return VACIAS.indexOf(llano_(x)) < 0; });
  return utiles.length ? utiles : todas;
}

/** 2: es ese nombre (con o sin extensión); 1: lleva todas sus palabras; menos: la parte que lleva, o tiene otra extensión. «2» también es «02». */
function parecido_(nombre, buscado) {
  var n = llano_(nombre), b = llano_(buscado);
  if (n === b || n.replace(/\.[a-z0-9]{1,8}$/, '') === b) return 2;
  var palabras = palabras_(b), sueltas = n.split(/[^0-9a-z]+/);
  var estan = palabras.filter(function (p) {
    if (/^\d{1,2}$/.test(p)) return sueltas.some(function (x) { return /^\d+$/.test(x) && Number(x) === Number(p); });
    return n.indexOf(p) >= 0;
  });
  var ext = extension_(b), suya = extension_(n);
  return palabras.length ? estan.length / palabras.length * (ext && suya && ext !== suya ? 0.9 : 1) : 0;
}

/** Una búsqueda de Drive por páginas, contra el tope de consultas de esta orden. */
function consultar_(q, paginas, cuenta) {
  var out = [], pagina;
  for (var i = 0; i < paginas; i++) {
    if (cuenta.n >= MAX_CONSULTAS) { cuenta.cortado = true; break; }
    cuenta.n++;
    var r = Drive.Files.list({ q: q, pageSize: 100, pageToken: pagina, orderBy: 'modifiedTime desc', supportsAllDrives: true, includeItemsFromAllDrives: true, fields: 'nextPageToken,files(' + CAMPOS + ')' });
    out = out.concat(r.files || []);
    pagina = r.nextPageToken;
    if (!pagina) return out;
  }
  if (pagina) cuenta.cortado = true;
  return out;
}

/** Los que más se parecen: si alguno es exacto, solo los exactos. `casi`: si no, los que llevan más de sus palabras (más de la mitad). */
function mejores_(lista, buscado, casi) {
  var notas = lista.map(function (m) { return parecido_(m.name, buscado); });
  var alta = notas.reduce(function (a, b) { return Math.max(a, b); }, 0);
  if (alta < (casi ? 0.6 : 1)) return [];
  return lista.filter(function (m, i) { return notas[i] === alta; });
}

/** Drive distingue tildes: la palabra como se escribió, sin ellas y con una en cada vocal (o la ñ). */
function conTildes_(palabra) {
  var base = palabra.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), otras = [palabra.toLowerCase(), base], CON = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', n: 'ñ' };
  for (var i = 0; i < base.length && otras.length < 12; i++) if (CON[base[i]]) otras.push(base.slice(0, i) + CON[base[i]] + base.slice(i + 1));
  return '(' + otras.filter(function (x, k) { return otras.indexOf(x) === k; }).map(function (x) { return "name contains '" + q_(x) + "'"; }).join(' or ') + ')';
}

/** En todo su Drive, por sus palabras; si ninguno las lleva todas, los que más se parecen (`cuenta.parecidos`). */
function enTodo_(buscado, carpetas, cuenta) {
  var tipo = carpetas ? " and mimeType = '" + CARPETA + "'" : '', fin = ' and trashed = false' + tipo;
  var claves = palabras_(buscado).filter(function (x) { return x.length > 2; }).sort(function (a, b) { return b.length - a.length; }).slice(0, 4).map(conTildes_);
  var halladas = mejores_(consultar_((claves.length ? claves.join(' and ') : "name contains '" + q_(buscado) + "'") + fin, 2, cuenta), buscado);
  if (halladas.length) return halladas;
  // Escrito distinto: se miran sus carpetas y se comparan aquí.
  if (carpetas) return mejores_(consultar_('trashed = false' + tipo, 5, cuenta), buscado);
  if (claves.length > 1) halladas = mejores_(consultar_('(' + claves.join(' or ') + ')' + fin, 3, cuenta), buscado, true);
  cuenta.parecidos = halladas.length > 0;
  return halladas;
}

/** Dentro de `bases` y, si ahí no está, en sus subcarpetas, nivel por nivel. `vistos`: lo que hay a la mano, para decirlo si no está. */
function bajo_(bases, buscado, soloCarpetas, cuenta, vistos) {
  var nivel = bases, ya = {}, todos = [];
  for (var hondo = 0; nivel.length && hondo <= MAX_HONDO; hondo++) {
    var hijos = [], sub = [];
    nivel.forEach(function (id) {
      consultar_("'" + q_(id) + "' in parents and trashed = false", 3, cuenta).forEach(function (m) {
        if (ya[m.id]) return;
        ya[m.id] = true;
        hijos.push(m);
        todos.push(m);
        if (m.mimeType === CARPETA) sub.push(m.id);
      });
    });
    if (!hondo) hijos.slice(0, 30).forEach(function (m) { vistos.push(m.name); });
    var halladas = mejores_(hijos.filter(function (m) { return !soloCarpetas || m.mimeType === CARPETA; }), buscado);
    if (halladas.length) return halladas;
    nivel = sub;
  }
  if (soloCarpetas) return [];
  var casi = mejores_(todos, buscado, true);
  cuenta.parecidos = casi.length > 0;
  return casi;
}

/** Por una ruta («Carpeta», «Subcarpeta», «archivo») o un nombre, en todo su Drive o bajo `carpeta`. Solo lee. */
function driveRuta_(t) {
  sinDrive_();
  var partes = (t.partes || []).slice(0, 10), cuenta = { n: 0, cortado: false }, vistos = [], falta = '';
  var bases = t.carpeta ? [t.carpeta] : null, halladas = [];
  for (var i = 0; i < partes.length; i++) {
    var ultima = i === partes.length - 1;
    vistos = [];
    if (bases) halladas = bajo_(bases, partes[i], !ultima, cuenta, vistos);
    else {
      halladas = enTodo_(partes[i], !ultima, cuenta);
      if (!halladas.length && ultima) halladas = bajo_(['root'], partes[i], false, cuenta, vistos);
    }
    if (!halladas.length) { falta = partes[i]; break; }
    bases = halladas.map(function (m) { return m.id; }).slice(0, 10);
  }
  var carpetas = {};
  return {
    archivos: halladas.slice(0, MAX_HALLADOS).map(function (m) { var extra = { ruta: rutaDe_(m, carpetas) }; return archivo_(m, halladas.length === 1 ? conHijos_(m, extra) : extra); }),
    total: halladas.length, falta: falta || undefined, hay: falta ? vistos : undefined, cortado: cuenta.cortado || undefined, parecidos: cuenta.parecidos || undefined
  };
}

// ---- traer y reemplazar

/** El archivo para Linky: el suyo tal cual; un Doc o una presentación de Google, en PDF; una hoja, en Excel. Solo lee. */
function driveBajar_(t) {
  var m = metaDe_(t.archivo), como = EXPORTA[m.mimeType], bytes, cortado;
  if (m.mimeType === CARPETA) throw falla_('limite', 'Es una carpeta: se traen archivos.');
  if (como) {
    // Drive.Files.export no sirve aquí: Apps Script devuelve como error todo lo que no es texto.
    if (como === '.xlsx') {
      var libro = libroExcel_(t.archivo);
      bytes = libro.bytes;
      cortado = libro.cortado || undefined;
    } else {
      bytes = DriveApp.getFileById(t.archivo).getAs('application/pdf').getBytes();
    }
  } else {
    if (String(m.mimeType).indexOf('application/vnd.google-apps.') === 0) throw falla_('limite', 'Ese tipo de archivo de Google no se puede traer.');
    if (Number(m.size) > MAX_SUBIDA) throw falla_('limite', 'El archivo pesa más de 10 MB.');
    bytes = DriveApp.getFileById(t.archivo).getBlob().getBytes();
    if (m.md5Checksum && md5_(bytes) !== m.md5Checksum) throw falla_('google', 'El archivo cambió mientras se leía. Intenta de nuevo.');
  }
  if (!bytes || bytes.length > MAX_SUBIDA) throw falla_('limite', 'El archivo pesa más de 10 MB.');
  return archivo_(m, { ruta: rutaDe_(m, {}), exportado: como, cortado: cortado, contenido: Utilities.base64Encode(bytes) });
}

/** Una hoja de Google como Excel: cada pestaña con sus valores (sin fórmulas ni formato). `cortado`: no cupo entera. */
function libroExcel_(id) {
  var XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  var NS = 'http://schemas.openxmlformats.org/', REL = NS + 'officeDocument/2006/relationships';
  var TIPO = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  var seguro = function (s) {
    return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  var letra = function (n) { var s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  var usados = {}, quedan = MAX_LIBRO, cortado = false, partes = [];
  // Excel admite nombres de 31 letras, sin estos signos y sin repetir.
  var nombre = function (s) {
    var base = String(s).replace(/[\[\]:*?\/\\]/g, ' ').replace(/^'+|'+$/g, '').slice(0, 31) || 'Hoja', x = base;
    for (var k = 2; usados[x.toLowerCase()]; k++) x = base.slice(0, 27) + ' ' + k;
    usados[x.toLowerCase()] = true;
    return x;
  };
  var parte = function (ruta, xml) { partes.push(Utilities.newBlob(XML + xml, 'text/xml', ruta)); };
  var pestanas = abrir_(id).getSheets().filter(function (h) { return String(h.getType()) === 'GRID'; }).map(function (h) {
    return { hoja: h, alto: h.getLastRow(), ancho: h.getLastColumn(), filas: 0 };
  });
  // Primero las pequeñas: si no cabe todo, solo se recortan las más grandes.
  pestanas.slice().sort(function (a, b) { return a.alto * a.ancho - b.alto * b.ancho; }).forEach(function (p) {
    p.filas = p.ancho ? Math.min(p.alto, Math.floor(quedan / p.ancho)) : 0;
    if (p.filas < p.alto) cortado = true;
    quedan -= p.filas * p.ancho;
  });
  var hojas = pestanas.map(function (p, i) {
    var xml = '';
    if (p.filas) {
      var rango = p.hoja.getRange(1, 1, p.filas, p.ancho), valores = rango.getValues(), vistos = rango.getDisplayValues();
      xml = valores.map(function (fila, y) {
        var celdas = fila.map(function (v, x) {
          if (v === '' || v === null) return '';
          var r = ' r="' + letra(x + 1) + (y + 1) + '"';
          if (typeof v === 'number' && isFinite(v)) return '<c' + r + '><v>' + v + '</v></c>';
          if (typeof v === 'boolean') return '<c' + r + ' t="b"><v>' + (v ? 1 : 0) + '</v></c>';
          return '<c' + r + ' t="inlineStr"><is><t xml:space="preserve">' + seguro(typeof v === 'string' ? v : vistos[y][x]) + '</t></is></c>';
        }).join('');
        return celdas ? '<row r="' + (y + 1) + '">' + celdas + '</row>' : '';
      }).join('');
    }
    parte('xl/worksheets/sheet' + (i + 1) + '.xml', '<worksheet xmlns="' + NS + 'spreadsheetml/2006/main"><sheetData>' + xml + '</sheetData></worksheet>');
    return nombre(p.hoja.getName());
  });
  if (!hojas.length) throw falla_('limite', 'Esa hoja de Google no tiene pestañas con celdas.');
  var cada = function (f) { return hojas.map(function (n, i) { return f(i + 1, n); }).join(''); };
  var estilos = hojas.length + 1;
  parte('xl/styles.xml', '<styleSheet xmlns="' + NS + 'spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>');
  parte('xl/workbook.xml', '<workbook xmlns="' + NS + 'spreadsheetml/2006/main" xmlns:r="' + REL + '"><sheets>' + cada(function (n, s) { return '<sheet name="' + seguro(s) + '" sheetId="' + n + '" r:id="rId' + n + '"/>'; }) + '</sheets></workbook>');
  parte('xl/_rels/workbook.xml.rels', '<Relationships xmlns="' + NS + 'package/2006/relationships">' + cada(function (n) { return '<Relationship Id="rId' + n + '" Type="' + REL + '/worksheet" Target="worksheets/sheet' + n + '.xml"/>'; }) + '<Relationship Id="rId' + estilos + '" Type="' + REL + '/styles" Target="styles.xml"/></Relationships>');
  parte('_rels/.rels', '<Relationships xmlns="' + NS + 'package/2006/relationships"><Relationship Id="rId1" Type="' + REL + '/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  parte('[Content_Types].xml', '<Types xmlns="' + NS + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + TIPO + 'sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="' + TIPO + 'styles+xml"/>' + cada(function (n) { return '<Override PartName="/xl/worksheets/sheet' + n + '.xml" ContentType="' + TIPO + 'worksheet+xml"/>'; }) + '</Types>');
  return { bytes: Utilities.zip(partes, 'libro.xlsx').getBytes(), cortado: cortado };
}

/** Contenido nuevo para el mismo archivo (id, enlace y permisos), solo si sigue como Linky lo vio (`base`, `antes`). */
function driveReemplazar_(t) {
  sinDrive_();
  if (!t.contenido) throw falla_('limite', 'Falta el archivo por subir.');
  var bytes = Utilities.base64Decode(t.contenido);
  if (bytes.length > MAX_SUBIDA) throw falla_('limite', 'El archivo pesa más de 10 MB.');
  if (md5_(bytes) !== t.md5) throw falla_('limite', 'El archivo llegó incompleto al puente. No se subió nada.');
  var candado = LockService.getScriptLock();
  if (!candado.tryLock(20000)) throw falla_('ocupada', 'Otra persona está guardando en Drive. No se cambió nada.');
  try {
    var m = metaDe_(t.archivo), nombre = t.nombre || m.name;
    if (!m.md5Checksum) throw falla_('limite', 'No es un archivo cuyo contenido se pueda reemplazar.');
    if (m.md5Checksum === t.md5 && m.name === nombre) return archivo_(m, { ya: true });
    if (m.md5Checksum !== t.base && m.md5Checksum !== t.md5) throw hayCambio_('El archivo cambió en Drive después de la vista previa.');
    if (m.name !== t.antes && m.name !== nombre) throw hayCambio_('Ahora se llama «' + m.name + '».');
    if (!(m.capabilities || {}).canEdit) throw falla_('sin_permiso', 'Tu cuenta de Google puede ver este archivo, pero no editarlo.');
    return archivo_(Drive.Files.update({ name: nombre }, t.archivo, Utilities.newBlob(bytes, m.mimeType, nombre), { supportsAllDrives: true, fields: CAMPOS }));
  } finally {
    candado.releaseLock();
  }
}

/** Comillas y barras de un texto para una búsqueda de Drive. */
function q_(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function listar_(q, cuantos) {
  return (Drive.Files.list({ q: q, pageSize: Math.min(MAX_ARCHIVOS, cuantos || MAX_ARCHIVOS), orderBy: 'modifiedTime desc', supportsAllDrives: true, includeItemsFromAllDrives: true, fields: 'files(' + CAMPOS + ')' }).files || []);
}

/** La versión de cada archivo y lo que cambió hace poco en cada carpeta. Solo lee. */
function driveVersiones_(t) {
  sinDrive_();
  var uno = function (id, como) {
    try { return como(id); } catch (err) { return { id: id, error: String((err && err.message) || err).slice(0, 200) }; }
  };
  return {
    archivos: (t.archivos || []).slice(0, 20).map(function (id) { return uno(id, function (x) { return archivo_(metaDe_(x)); }); }),
    carpetas: (t.carpetas || []).slice(0, 5).map(function (id) {
      return uno(id, function (x) { metaDe_(x); return { id: x, hijos: listar_("'" + q_(x) + "' in parents and trashed = false", 30).map(function (m) { return archivo_(m); }) }; });
    })
  };
}

/** Un archivo por su nombre (en una carpeta o en todo su Drive). Solo lee. */
function driveBuscar_(t) {
  sinDrive_();
  var q = "name contains '" + q_(t.nombre) + "' and trashed = false" + (t.carpeta ? " and '" + q_(t.carpeta) + "' in parents" : '');
  return { archivos: listar_(q, 10).map(function (m) { return archivo_(m); }) };
}

/** Lo que ya hizo esta orden (la misma clave), si lo hizo. */
function porClave_(clave) {
  if (!clave) return null;
  return listar_("appProperties has { key='linky' and value='" + q_(clave) + "' } and trashed = false", 1)[0] || null;
}

function hayCambio_(texto) {
  return falla_('cambio', texto);
}

/** Copia una plantilla o un archivo; en un Doc o una hoja de Google cambia los textos pedidos. */
function driveCopiar_(t) {
  sinDrive_();
  var ya = porClave_(t.clave);
  if (ya) return archivo_(ya, { ya: true });
  var origen = metaDe_(t.archivo);
  if (origen.mimeType === CARPETA) throw falla_('limite', 'Es una carpeta: se copian archivos.');
  if (t.carpeta) {
    var destino = metaDe_(t.carpeta);
    if (destino.mimeType !== CARPETA) throw falla_('limite', 'El destino no es una carpeta.');
    if (!(destino.capabilities || {}).canAddChildren) throw falla_('sin_permiso', 'No puedes agregar archivos en esa carpeta.');
  }
  var copia = Drive.Files.copy({ name: t.nombre || origen.name, parents: t.carpeta ? [t.carpeta] : undefined, appProperties: { linky: t.clave } }, t.archivo, { supportsAllDrives: true, fields: CAMPOS });
  var avisos = [];
  var cambiados = 0;
  // Ya existe la copia: lo que falle al cambiar textos se dice, no se repite.
  try {
    cambiados = reemplazar_(copia, t.reemplazos || []);
  } catch (err) {
    avisos.push('No se pudieron cambiar los textos: ' + String((err && err.message) || err).slice(0, 200));
  }
  return archivo_(copia, { cambiados: cambiados, avisos: avisos });
}

function reemplazar_(m, reemplazos) {
  if (!reemplazos.length) return 0;
  var n = 0;
  if (m.mimeType === 'application/vnd.google-apps.document') {
    var doc = DocumentApp.openById(m.id);
    var partes = [doc.getBody(), doc.getHeader(), doc.getFooter()].filter(function (x) { return x; });
    reemplazos.forEach(function (r) {
      var patron = String(r.buscar).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      partes.forEach(function (p) { if (p.findText(patron)) { n++; p.replaceText(patron, String(r.poner)); } });
    });
    doc.saveAndClose();
    return n;
  }
  if (m.mimeType === 'application/vnd.google-apps.spreadsheet') {
    var libro = SpreadsheetApp.openById(m.id);
    reemplazos.forEach(function (r) { n += libro.createTextFinder(String(r.buscar)).replaceAllWith(String(r.poner)); });
    return n;
  }
  throw falla_('limite', 'Los textos se cambian en un Doc o en una hoja de Google.');
}

/** Pasa el archivo a la carpeta, solo si sigue en las que Linky vio (`antes`). */
function driveMover_(t) {
  sinDrive_();
  var m = metaDe_(t.archivo), padres = m.parents || [];
  if (padres.length === 1 && padres[0] === t.carpeta) return archivo_(m, { ya: true });
  if (JSON.stringify(padres.slice().sort()) !== JSON.stringify((t.antes || []).slice().sort())) throw hayCambio_('El archivo cambió de carpeta después de la vista previa.');
  var destino = metaDe_(t.carpeta);
  if (destino.mimeType !== CARPETA) throw falla_('limite', 'El destino no es una carpeta.');
  if (!(m.capabilities || {}).canEdit) throw falla_('sin_permiso', 'No puedes mover ese archivo.');
  var r = Drive.Files.update({}, t.archivo, null, { addParents: t.carpeta, removeParents: padres.join(','), supportsAllDrives: true, fields: CAMPOS });
  return archivo_(r);
}

/** Le pone otro nombre, solo si se sigue llamando como Linky lo vio (`antes`). */
function driveRenombrar_(t) {
  sinDrive_();
  var m = metaDe_(t.archivo);
  if (m.name === t.nombre) return archivo_(m, { ya: true });
  if (m.name !== t.antes) throw hayCambio_('Ahora se llama «' + m.name + '».');
  if (!(m.capabilities || {}).canEdit) throw falla_('sin_permiso', 'No puedes renombrar ese archivo.');
  return archivo_(Drive.Files.update({ name: t.nombre }, t.archivo, null, { supportsAllDrives: true, fields: CAMPOS }));
}

/** Le da acceso a cada persona; a quien ya lo tiene igual o mayor no se le cambia nada. */
function driveCompartir_(t) {
  sinDrive_();
  var m = metaDe_(t.archivo);
  if (!(m.capabilities || {}).canShare) throw falla_('sin_permiso', 'No puedes compartir ese archivo.');
  var tiene = {};
  (Drive.Permissions.list(t.archivo, { supportsAllDrives: true, fields: 'permissions(emailAddress,role,type)' }).permissions || []).forEach(function (p) {
    if (p.emailAddress) tiene[p.emailAddress.toLowerCase()] = Math.max(tiene[p.emailAddress.toLowerCase()] || 0, NIVEL[p.role] || 0);
  });
  var hecho = [];
  (t.personas || []).slice(0, 50).forEach(function (p) {
    var correo = String(p.correo).toLowerCase(), rol = ROL[p.rol] || 'reader';
    if ((tiene[correo] || 0) >= NIVEL[rol]) return hecho.push({ correo: correo, rol: p.rol, ya: true });
    Drive.Permissions.create({ type: 'user', role: rol, emailAddress: correo }, t.archivo, { supportsAllDrives: true, sendNotificationEmail: !!t.avisar, emailMessage: t.avisar && t.mensaje ? String(t.mensaje).slice(0, 1000) : undefined });
    hecho.push({ correo: correo, rol: p.rol });
  });
  return archivo_(m, { compartido: hecho });
}

/** Sube un documento de Linky a una carpeta. */
function driveSubir_(t) {
  sinDrive_();
  var ya = porClave_(t.clave);
  if (ya) return archivo_(ya, { ya: true });
  if (!t.contenido) throw falla_('limite', 'Falta el archivo por subir.');
  var bytes = Utilities.base64Decode(t.contenido);
  if (bytes.length > MAX_SUBIDA) throw falla_('limite', 'El archivo pesa más de 10 MB.');
  if (md5_(bytes) !== t.md5) throw falla_('limite', 'El archivo llegó incompleto al puente. No se subió nada.');
  var destino = metaDe_(t.carpeta);
  if (destino.mimeType !== CARPETA) throw falla_('limite', 'El destino no es una carpeta.');
  if (!(destino.capabilities || {}).canAddChildren) throw falla_('sin_permiso', 'No puedes agregar archivos en esa carpeta.');
  var r = Drive.Files.create({ name: t.nombre, parents: [t.carpeta], mimeType: t.mime, appProperties: { linky: t.clave } }, Utilities.newBlob(bytes, t.mime, t.nombre), { supportsAllDrives: true, fields: CAMPOS });
  return archivo_(r);
}

/** Una carpeta dentro de otra; si ya hay una con ese nombre, esa. */
function driveCarpeta_(t) {
  sinDrive_();
  var ya = porClave_(t.clave) || listar_("'" + q_(t.padre) + "' in parents and name = '" + q_(t.nombre) + "' and mimeType = '" + CARPETA + "' and trashed = false", 1)[0];
  if (ya) return archivo_(ya, { ya: true });
  var padre = metaDe_(t.padre);
  if (padre.mimeType !== CARPETA) throw falla_('limite', 'El destino no es una carpeta.');
  if (!(padre.capabilities || {}).canAddChildren) throw falla_('sin_permiso', 'No puedes crear carpetas ahí.');
  return archivo_(Drive.Files.create({ name: t.nombre, parents: [t.padre], mimeType: CARPETA, appProperties: { linky: t.clave } }, null, { supportsAllDrives: true, fields: CAMPOS }));
}

// ----------------------------------------------------------------------------------------------------- enviar correo

/** Un correo de los últimos enviados que lleva la clave de Linky. */
function enviadoCon_(clave) {
  var ids = (Gmail.Users.Messages.list('me', { labelIds: ['SENT'], maxResults: 25, fields: 'messages/id' }).messages || []).map(function (m) { return m.id; });
  for (var i = 0; i < ids.length; i++) {
    var m = Gmail.Users.Messages.get('me', ids[i], { format: 'metadata', metadataHeaders: ['X-Linky-Clave', 'From'], fields: 'id,threadId,payload/headers' });
    var h = {};
    ((m.payload && m.payload.headers) || []).forEach(function (x) { h[x.name.toLowerCase()] = x.value; });
    if (h['x-linky-clave'] === clave) return { id: m.id, hilo: m.threadId, de: h.from || '', ya: true };
  }
  return null;
}

function linea_(texto) {
  return String(texto || '').replace(/[\r\n]+/g, ' ').trim();
}

function encabezado_(texto) {
  return '=?UTF-8?B?' + Utilities.base64Encode(linea_(texto), Utilities.Charset.UTF_8) + '?=';
}

function partir_(b64) {
  return b64.replace(/(.{76})/g, '$1\r\n');
}

/** Envía lo que la persona permitió: para, copia, asunto, texto y adjuntos. Si ya se envió (la misma clave), no se repite. */
function correoEnviar_(t) {
  if (typeof Gmail === 'undefined') throw falla_('sin_gmail', 'Al puente le falta el servicio de Gmail: quien administra Linky debe publicar la versión nueva.');
  var ya = enviadoCon_(t.clave);
  if (ya) return ya;
  var correo = /^[^\s@<>,;"]+@[^\s@<>,;"]+$/;
  var para = (t.para || []).filter(function (x) { return correo.test(x); }), cc = (t.cc || []).filter(function (x) { return correo.test(x); });
  if (!para.length || para.length !== (t.para || []).length || cc.length !== (t.cc || []).length) throw falla_('limite', 'Hay una dirección de correo que no es válida.');
  var limite = 'linky' + Utilities.getUuid().replace(/-/g, '');
  var partes = [
    t.de ? 'From: ' + linea_(t.de) : '', 'To: ' + para.join(', '), cc.length ? 'Cc: ' + cc.join(', ') : '', 'Subject: ' + encabezado_(t.asunto), 'X-Linky-Clave: ' + linea_(t.clave), 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="' + limite + '"', '', '--' + limite, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', partir_(Utilities.base64Encode(String(t.cuerpo || ''), Utilities.Charset.UTF_8))
  ].filter(function (x, i) { return x !== '' || i > 6; });
  (t.adjuntos || []).slice(0, 5).forEach(function (a) {
    if (md5_(Utilities.base64Decode(a.contenido)) !== a.md5) throw falla_('limite', 'Un adjunto llegó incompleto al puente. No se envió nada.');
    partes.push('--' + limite, 'Content-Type: ' + linea_(a.tipo) + '; name="' + encabezado_(a.nombre) + '"', 'Content-Disposition: attachment; filename="' + encabezado_(a.nombre) + '"', 'Content-Transfer-Encoding: base64', '', partir_(a.contenido));
  });
  partes.push('--' + limite + '--', '');
  var r = Gmail.Users.Messages.send({ raw: Utilities.base64EncodeWebSafe(partes.join('\r\n'), Utilities.Charset.UTF_8) }, 'me');
  // Con qué dirección salió de verdad: Gmail usa la de la persona si la del área no está en «Enviar como».
  var h = {};
  try {
    ((Gmail.Users.Messages.get('me', r.id, { format: 'metadata', metadataHeaders: ['From'], fields: 'payload/headers' }).payload || {}).headers || []).forEach(function (x) { h[x.name.toLowerCase()] = x.value; });
  } catch (err) {
    // se envió; solo no se sabe con qué dirección
  }
  return { id: r.id, hilo: r.threadId, de: h.from || '' };
}

// ----------------------------------------------------------------------------------------------------------- página

/**
 * La página que habla con Linky en el navegador. En un marco oculto, Linky es la ventana de arriba y se le habla directo. En una
 * pestaña no hay vínculo con quien la abrió (así no puede tocar la ventana de Linky): Linky saluda primero y se le contesta a ella.
 * Siempre se escribe con la dirección exacta de Linky como destino: si no es ella, el navegador no entrega el mensaje. Al recibir se
 * revisa la dirección y, para obedecer, además la ventana y el código.
 */
function paginaNavegador_(codigo) {
  var datos = JSON.stringify({ linky: LINKY, codigo: codigo, correo: correoMio_(), version: VERSION }).replace(/</g, '\\u003c');
  var cliente = function (D) {
    var ventanas = [window.top];
    var visto = 0;
    function decir(m) {
      m.puente = D.codigo;
      ventanas.forEach(function (w) { try { w.postMessage(m, D.linky); } catch (e) { /* cerrada */ } });
    }
    function hola() { decir({ tipo: 'hola', correo: D.correo, version: D.version }); }
    function poner(titulo, texto) {
      document.querySelector('h1').textContent = titulo;
      document.querySelector('p').textContent = texto;
    }
    window.addEventListener('message', function (e) {
      var m = e.data;
      if (e.origin !== D.linky || !m) return;
      if (m.tipo === 'toca') {
        if (ventanas.indexOf(e.source) < 0) ventanas.push(e.source);
        hola();
        return;
      }
      if (ventanas.indexOf(e.source) < 0 || m.puente !== D.codigo) return;
      visto = Date.now();
      if (m.tipo === 'texto') poner(String(m.titulo), String(m.texto));
      if (m.tipo !== 'orden') return;
      google.script.run
        .withSuccessHandler(function (r) { decir({ tipo: 'entrega', n: m.n, datos: r }); })
        .withFailureHandler(function () { decir({ tipo: 'entrega', n: m.n, datos: null }); })
        .atender(JSON.stringify(m.tareas));
    });
    hola();
    // Si Linky se recarga, se vuelven a encontrar solas.
    setInterval(function () { if (Date.now() - visto > 15000) hola(); }, 5000);
    setTimeout(function () { if (!visto) poner('Vuelve a Linky', 'Esta página se abre desde Linky: Conectores › Google › Conectar. Si ya lo hiciste, pulsa el botón otra vez.'); }, 12000);
  };
  return pagina_('Conectando…', 'Un momento: estamos pasando tus datos a Linky.', '<script>(' + cliente.toString() + ')(' + datos + ');</' + 'script>')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function pagina_(titulo, texto, extra) {
  var seguro = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  return HtmlService.createHtmlOutput('<div style="font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:15vh auto;padding:0 1.5rem;text-align:center"><h1 style="font-size:1.5rem">' + seguro(titulo) + '</h1><p>' + seguro(texto) + '</p></div>' + (extra || ''))
    .setTitle('Puente de Linky')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
