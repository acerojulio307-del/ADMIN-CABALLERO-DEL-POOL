/* ============================================================================
   EL CABALLERO DEL POOL (Gentleman Pool Bar) · @gentlmanpool.pzo
   LÓGICA DEL PANEL DE ADMINISTRADOR EN TIEMPO REAL (admin.js)
   ============================================================================ */

(function () {
  "use strict";

  const CUENTAS_ADMIN = {
    "dueno@caballerodelpool.com": {
      nombre: "Dueño",
      rol: "Dueño · dueno@caballerodelpool.com"
    },
    "administracion@caballerodelpool.com": {
      nombre: "Administración",
      rol: "Administración · administracion@caballerodelpool.com"
    }
  };

  const AdminState = {
    autenticado: false,
    usuarioNombre: "Dueño",
    usuarioEmail: "dueno@caballerodelpool.com",
    config: null,
    productos: [],
    mesas: [],
    reservas: [],
    pedidosDelivery: [],
    cierresDiarios: [],
    cierresMensuales: [],
    moduloActivo: "reservas",
    fechaHoyActual: Utils.getHoyISO(),
    fechaFiltro: Utils.getHoyISO(),
    cierreDiaFecha: Utils.getHoyISO(),
    cierreMesPeriodo: Utils.getHoyISO().slice(0, 7),
    horaInspeccionMapa: Utils.getHoraActualBloque(15, 23),
    estadoFiltro: "activas",
    busquedaCatalogo: "",
    categoriaFiltroCatalogo: "todos",
    sonidoActivo: true,
    notificacionesNavegadorActivas: true,
    idsReservasConocidas: new Set(),
    idsPedidosConocidos: new Set()
  };

  // ==========================================================================
  // 1. INICIALIZACIÓN Y AUTENTICACIÓN (CUENTAS: DUEÑO Y ADMINISTRACIÓN · SUPABASE AUTH)
  // ==========================================================================
  document.addEventListener("DOMContentLoaded", async () => {
    inicializarSelectoresAdmin();
    bindEventosAuth();
    bindEventosAdminUI();

    const conexion = await window.CaballeroDB.init();
    const statusEl = document.getElementById("admin-conn-status");
    if (statusEl) {
      statusEl.textContent =
        conexion.modo === "supabase"
          ? "Supabase Conectado en Tiempo Real"
          : "Sincronización Local en Tiempo Real";
    }

    AdminState.config = await window.CaballeroDB.obtenerConfiguracion();

    // Restaurar última cuenta seleccionada y contraseña guardada en el navegador si aplica
    const selectCuenta = document.getElementById("admin-cuenta-select");
    const lastEmail = localStorage.getItem("caballero_admin_last_email") || "dueno@caballerodelpool.com";
    if (selectCuenta && CUENTAS_ADMIN[lastEmail]) {
      selectCuenta.value = lastEmail;
    }
    actualizarEtiquetaRolCuenta();

    // Verificar si ya había sesión autenticada en Supabase Auth y recordada en el navegador
    if (
      sessionStorage.getItem("caballero_admin_logged") === "true" ||
      localStorage.getItem("caballero_admin_logged_persistent") === "true"
    ) {
      let sesionActivaEmail =
        sessionStorage.getItem("caballero_admin_email") ||
        localStorage.getItem("caballero_admin_last_email") ||
        "dueno@caballerodelpool.com";

      if (window.CaballeroDB.supabase) {
        try {
          const { data } = await window.CaballeroDB.supabase.auth.getSession();
          if (data?.session?.user?.email) {
            sesionActivaEmail = data.session.user.email.toLowerCase();
          }
        } catch (_) {}
      }

      if (CUENTAS_ADMIN[sesionActivaEmail]) {
        AdminState.usuarioEmail = sesionActivaEmail;
        AdminState.usuarioNombre = CUENTAS_ADMIN[sesionActivaEmail].nombre;
        await window.CaballeroDB.recheckSupabaseTables();
        await desbloquearPanelAdmin();
      }
    }

    // Suscripción en tiempo real a reservas, pedidos de delivery, catálogo y configuración
    window.CaballeroDB.onRealtimeChange(async (info) => {
      if (!AdminState.autenticado) return;
      await manejarEventoRealtimeAdmin(info);
    });

    // Verificación automática periódica cada 5 segundos para detectar nuevas reservas/delivery,
    // liberar mesas vencidas y ejecutar cierre automático al cruzar las 12:00 AM (medianoche)
    setInterval(async () => {
      if (!AdminState.autenticado) return;
      const hoy = Utils.getHoyISO();
      if (hoy !== AdminState.fechaHoyActual) {
        const diaAnterior = AdminState.fechaHoyActual;
        AdminState.fechaHoyActual = hoy;
        AdminState.fechaFiltro = hoy;
        AdminState.cierreDiaFecha = hoy;
        AdminState.cierreMesPeriodo = hoy.slice(0, 7);
        const inputFecha = document.getElementById("admin-filtro-fecha");
        if (inputFecha) inputFecha.value = hoy;
        await window.CaballeroDB.verificarCierresAutomaticos("Sistema (12:00 AM)");
        await cargarDatosCompletosAdmin(false);
        mostrarToast(`🕛 12:00 AM: Cierre automático del día ${diaAnterior} guardado en Supabase. Nuevo día iniciado en 0.`, "success");
        return;
      }
      await window.CaballeroDB.limpiarReservasVencidas();
      await recargarReservasYMesaMapa(true);
      await recargarPedidosDelivery(true);
    }, 5000);
  });

  function actualizarEtiquetaRolCuenta() {
    const selectCuenta = document.getElementById("admin-cuenta-select");
    const rolLabel = document.getElementById("admin-rol-cuenta");
    const hiddenUser = document.getElementById("admin-hidden-username");
    const passInput = document.getElementById("admin-password-input");
    const email = selectCuenta?.value || "dueno@caballerodelpool.com";
    const info = CUENTAS_ADMIN[email] || CUENTAS_ADMIN["dueno@caballerodelpool.com"];

    if (rolLabel) {
      rolLabel.textContent = info.rol;
    }
    if (hiddenUser) {
      hiddenUser.value = email;
    }
    if (passInput) {
      const savedPass = localStorage.getItem("caballero_admin_saved_pass_" + email) || "";
      passInput.value = savedPass;
    }
  }

  function bindEventosAuth() {
    const formLogin = document.getElementById("form-login-password");
    const selectCuenta = document.getElementById("admin-cuenta-select");
    const passInput = document.getElementById("admin-password-input");
    const rememberChk = document.getElementById("admin-remember-browser");
    const errorEl = document.getElementById("admin-login-error");
    const btnSubmit = document.getElementById("btn-login-submit");
    const btnToggleVis = document.getElementById("btn-toggle-pass-visibility");

    selectCuenta?.addEventListener("change", () => {
      if (errorEl) errorEl.style.display = "none";
      actualizarEtiquetaRolCuenta();
    });

    btnToggleVis?.addEventListener("click", () => {
      if (!passInput) return;
      const isPass = passInput.type === "password";
      passInput.type = isPass ? "text" : "password";
      btnToggleVis.textContent = isPass ? "🙈" : "👁️";
    });

    passInput?.addEventListener("input", () => {
      if (errorEl) errorEl.style.display = "none";
    });

    formLogin?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = (selectCuenta?.value || "dueno@caballerodelpool.com").trim().toLowerCase();
      const inputPass = (passInput?.value || "").trim();
      if (!inputPass) return;

      if (btnSubmit) btnSubmit.disabled = true;
      if (errorEl) errorEl.style.display = "none";

      let accesoValido = false;
      try {
        if (window.CaballeroDB.supabase) {
          const { error } = await window.CaballeroDB.supabase.auth.signInWithPassword({
            email,
            password: inputPass
          });
          if (!error) {
            accesoValido = true;
            await window.CaballeroDB.recheckSupabaseTables();
          }
        }
      } catch (_) {}

      if (btnSubmit) btnSubmit.disabled = false;

      if (!accesoValido) {
        if (errorEl) {
          errorEl.textContent = "Contraseña incorrecta.";
          errorEl.style.display = "block";
        }
        return;
      }

      const cuentaInfo = CUENTAS_ADMIN[email] || { nombre: "Dueño" };
      AdminState.usuarioEmail = email;
      AdminState.usuarioNombre = cuentaInfo.nombre;

      sessionStorage.setItem("caballero_admin_logged", "true");
      sessionStorage.setItem("caballero_admin_email", email);
      localStorage.setItem("caballero_admin_last_email", email);

      if (rememberChk && rememberChk.checked) {
        localStorage.setItem("caballero_admin_logged_persistent", "true");
        localStorage.setItem("caballero_admin_saved_pass_" + email, inputPass);
      } else {
        localStorage.removeItem("caballero_admin_logged_persistent");
        localStorage.removeItem("caballero_admin_saved_pass_" + email);
      }

      await reproducirAnimacionBurstLogin(() => desbloquearPanelAdmin());
      solicitarPermisoNotificacionesNavegador(false);
      mostrarToast(`Sesión iniciada como ${cuentaInfo.nombre} (${email}).`, "success");
    });

    document.getElementById("btn-admin-logout")?.addEventListener("click", async () => {
      sessionStorage.removeItem("caballero_admin_logged");
      sessionStorage.removeItem("caballero_admin_email");
      localStorage.removeItem("caballero_admin_logged_persistent");
      if (window.CaballeroDB.supabase) {
        try {
          await window.CaballeroDB.supabase.auth.signOut();
        } catch (_) {}
      }
      window.location.reload();
    });
  }

  // Animación Premium al Iniciar Sesión: Logo + Dispersión de Partículas Doradas (Burst) + Onda Expansiva
  function reproducirAnimacionBurstLogin(onRevealPanel) {
    return new Promise((resolve) => {
      const loginCard = document.getElementById("admin-login-card");
      const overlay = document.getElementById("login-burst-overlay");
      const logoEl = document.getElementById("login-burst-logo");
      const waveEl = document.getElementById("login-burst-wave");
      const canvas = document.getElementById("login-burst-canvas");

      if (!overlay || !logoEl || !canvas) {
        Promise.resolve(onRevealPanel()).then(resolve);
        return;
      }

      // 1. La tarjeta de login desaparece
      if (loginCard) {
        loginCard.style.opacity = "0";
        loginCard.style.transform = "scale(0.88)";
      }

      overlay.style.display = "flex";
      overlay.style.opacity = "1";
      overlay.style.transition = "opacity 0.52s ease";

      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      const ctx = canvas.getContext("2d");
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;

      // 2. El logo aparece en el centro con brillo dorado
      logoEl.style.transition = "transform 0.42s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.38s ease, filter 0.38s ease";
      requestAnimationFrame(() => {
        logoEl.style.opacity = "1";
        logoEl.style.transform = "scale(1.12)";
        logoEl.style.filter = "brightness(1.25) drop-shadow(0 0 28px rgba(245, 197, 66, 0.95))";
      });

      const panelReadyPromise = Promise.resolve(onRevealPanel());

      // 3. El logo se desintegra en partículas doradas mientras la onda expansiva descubre el panel
      setTimeout(() => {
        logoEl.style.transition = "transform 0.28s ease-in, opacity 0.25s ease-in";
        logoEl.style.transform = "scale(1.45)";
        logoEl.style.opacity = "0";

        if (waveEl) {
          waveEl.style.transition = "transform 0.85s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.85s ease-out";
          waveEl.style.opacity = "0.95";
          waveEl.style.transform = "scale(0.5)";
          requestAnimationFrame(() => {
            waveEl.style.transform = "scale(18)";
            waveEl.style.opacity = "0";
          });
        }

        const colores = ["#F5C542", "#D4AF37", "#FFF3B0", "#FDE047", "#F59E0B", "#FFFFFF"];
        const particulas = Array.from({ length: 150 }, () => {
          const ang = Math.random() * Math.PI * 2;
          const vel = 2.8 + Math.random() * 11.5;
          return {
            x: cx + (Math.random() - 0.5) * 70,
            y: cy + (Math.random() - 0.5) * 70,
            vx: Math.cos(ang) * vel,
            vy: Math.sin(ang) * vel,
            r: 1.8 + Math.random() * 4.4,
            alpha: 1,
            decay: 0.014 + Math.random() * 0.016,
            color: colores[Math.floor(Math.random() * colores.length)]
          };
        });

        let frameCount = 0;
        function animarParticulas() {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          let vivas = 0;
          particulas.forEach((p) => {
            if (p.alpha <= 0) return;
            p.x += p.vx;
            p.y += p.vy;
            p.vx *= 0.975;
            p.vy *= 0.975;
            p.alpha -= p.decay;
            if (p.alpha > 0) {
              vivas++;
              ctx.save();
              ctx.globalAlpha = Math.max(0, p.alpha);
              ctx.fillStyle = p.color;
              ctx.shadowBlur = 12;
              ctx.shadowColor = "#F5C542";
              ctx.beginPath();
              ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();
            }
          });
          frameCount++;
          if (vivas > 0 && frameCount < 75) {
            requestAnimationFrame(animarParticulas);
          } else {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
          }
        }
        requestAnimationFrame(animarParticulas);

        setTimeout(() => {
          overlay.style.opacity = "0";
          setTimeout(async () => {
            overlay.style.display = "none";
            if (loginCard) {
              loginCard.style.opacity = "1";
              loginCard.style.transform = "scale(1)";
            }
            await panelReadyPromise;
            resolve();
          }, 520);
        }, 420);
      }, 520);
    });
  }

  async function desbloquearPanelAdmin() {
    AdminState.autenticado = true;
    const gate = document.getElementById("admin-auth-gate");
    const shell = document.getElementById("admin-app-shell");
    if (gate) gate.classList.remove("open");
    if (shell) shell.style.display = "flex";

    setText("admin-session-user", `👤 Sesión: ${AdminState.usuarioNombre}`);
    actualizarBotonNotificacionesUI();
    await window.CaballeroDB.verificarCierresAutomaticos("Sistema (12:00 AM)");
    await cargarDatosCompletosAdmin(false);
  }

  async function cargarDatosCompletosAdmin(notificarNuevas = false) {
    const [config, productos, mesas, reservas, pedidos] = await Promise.all([
      window.CaballeroDB.obtenerConfiguracion(),
      window.CaballeroDB.obtenerProductos(),
      window.CaballeroDB.obtenerMesas(),
      window.CaballeroDB.obtenerReservas({ fecha: null, soloActivas: false }),
      window.CaballeroDB.obtenerPedidosDelivery({ fecha: null, soloActivas: false })
    ]);

    AdminState.config = config;
    AdminState.productos = productos;
    AdminState.mesas = mesas;

    if (!notificarNuevas) {
      reservas.forEach((r) => AdminState.idsReservasConocidas.add(r.id));
      pedidos.forEach((p) => AdminState.idsPedidosConocidos.add(p.id));
      const pendRes = reservas.filter((r) => r.estado === "pendiente").length;
      const pendPed = pedidos.filter((p) => p.estado === "pendiente").length;
      if (pendRes + pendPed > 0) {
        mostrarToast(
          `🔔 Tienes ${pendRes} reserva(s) y ${pendPed} pedido(s) pendiente(s) por revisar.`,
          "info"
        );
      }
    } else {
      notificarSiHayNuevaReserva(reservas);
      notificarSiHayNuevoPedidoDelivery(pedidos);
    }

    AdminState.reservas = reservas;
    AdminState.pedidosDelivery = pedidos;

    renderKPIsYReservas();
    renderPedidosDeliveryAdmin();
    renderMiniMapaEnVivo();
    renderCatalogoAdmin();
    poblarFormularioConfiguracion();
    if (AdminState.moduloActivo === "cierres") {
      await cargarYRenderizarCierres();
    }
  }

  function notificarSiHayNuevaReserva(reservas) {
    const nuevaEntrante = reservas.find(
      (r) => !AdminState.idsReservasConocidas.has(r.id) && r.estado === "pendiente"
    );
    reservas.forEach((r) => AdminState.idsReservasConocidas.add(r.id));
    if (nuevaEntrante) {
      const msg = `Mesa ${nuevaEntrante.mesa_codigo} · ${nuevaEntrante.cliente_nombre} (${nuevaEntrante.fecha} · ${Utils.formatHora12(nuevaEntrante.hora_llegada)})`;
      reproducirSonidoNuevaReserva();
      mostrarToast(`🔔 ¡Nueva Reserva de Mesa! ${msg}`, "success");
      dispararNotificacionNavegador("🎱 ¡Nueva Reserva de Mesa!", msg);
    }
  }

  function notificarSiHayNuevoPedidoDelivery(pedidos) {
    const nuevoPedido = pedidos.find(
      (p) => !AdminState.idsPedidosConocidos.has(p.id) && p.estado === "pendiente"
    );
    pedidos.forEach((p) => AdminState.idsPedidosConocidos.add(p.id));
    if (nuevoPedido) {
      const etiquetaMod = nuevoPedido.modalidad === "retiro" ? "Retiro en Local" : "Delivery";
      const msg = `${etiquetaMod} · ${nuevoPedido.cliente_nombre} (${Utils.formatUSD(nuevoPedido.subtotal_usd)})`;
      reproducirSonidoNuevaReserva();
      mostrarToast(`🛵 ¡Nuevo Pedido de ${etiquetaMod}! ${msg}`, "success");
      dispararNotificacionNavegador(`🛵 ¡Nuevo Pedido de ${etiquetaMod}!`, msg);
    }
  }

  async function manejarEventoRealtimeAdmin(info) {
    const tabla = info?.tabla || "all";
    if (tabla === "reservas" || tabla === "mesas" || tabla === "all") {
      await recargarReservasYMesaMapa(true);
    }
    if (tabla === "pedidos_delivery" || tabla === "all") {
      await recargarPedidosDelivery(true);
    }
    if (tabla === "productos_menu" || tabla === "all") {
      AdminState.productos = await window.CaballeroDB.obtenerProductos();
      renderCatalogoAdmin();
    }
    if (tabla === "configuracion_local" || tabla === "all") {
      AdminState.config = await window.CaballeroDB.obtenerConfiguracion();
      poblarFormularioConfiguracion();
      renderKPIsYReservas();
    }
  }

  async function recargarReservasYMesaMapa(detectarNueva = false) {
    const reservas = await window.CaballeroDB.obtenerReservas({
      fecha: null,
      soloActivas: false
    });

    if (detectarNueva) {
      notificarSiHayNuevaReserva(reservas);
    } else {
      reservas.forEach((r) => AdminState.idsReservasConocidas.add(r.id));
    }

    AdminState.reservas = reservas;
    renderKPIsYReservas();
    renderMiniMapaEnVivo();
  }

  async function recargarPedidosDelivery(detectarNuevo = false) {
    const pedidos = await window.CaballeroDB.obtenerPedidosDelivery({
      fecha: null,
      soloActivas: false
    });

    if (detectarNuevo) {
      notificarSiHayNuevoPedidoDelivery(pedidos);
    } else {
      pedidos.forEach((p) => AdminState.idsPedidosConocidos.add(p.id));
    }

    AdminState.pedidosDelivery = pedidos;
    renderKPIsYReservas();
    renderPedidosDeliveryAdmin();
  }

  // ==========================================================================
  // 2. MÓDULO 1: CENTRO DE RESERVAS EN TIEMPO REAL Y ACCIONES RÁPIDAS
  // ==========================================================================
  function inicializarSelectoresAdmin() {
    const inputFecha = document.getElementById("admin-filtro-fecha");
    if (inputFecha) {
      inputFecha.value = AdminState.fechaFiltro;
    }

    const bloques = Utils.getBloquesHoraLlegada(15, 23);
    const selectHoraMapa = document.getElementById("admin-filtro-hora-mapa");
    if (selectHoraMapa) {
      selectHoraMapa.innerHTML = bloques
        .map(
          (b) =>
            `<option value="${b.valor}" ${b.valor === AdminState.horaInspeccionMapa ? "selected" : ""}>Inspeccionar: ${b.etiqueta}</option>`
        )
        .join("");
    }

    const selectManualHora = document.getElementById("manual-hora");
    if (selectManualHora) {
      selectManualHora.innerHTML = bloques
        .map((b) => `<option value="${b.valor}">${b.etiqueta}</option>`)
        .join("");
    }

    const inputManualFecha = document.getElementById("manual-fecha");
    if (inputManualFecha) {
      inputManualFecha.value = AdminState.fechaFiltro;
    }

    // Selector de categorías en el Gestor de Catálogo y en el Modal CRUD
    const selectCatFilter = document.getElementById("admin-catalog-cat-filter");
    if (selectCatFilter) {
      selectCatFilter.innerHTML = window.CATEGORIAS_MENU.map(
        (c) => `<option value="${c.id}">${c.icono} ${c.nombre}</option>`
      ).join("");
    }

    const selectProdCat = document.getElementById("prod-categoria");
    if (selectProdCat) {
      selectProdCat.innerHTML = window.CATEGORIAS_MENU.filter((c) => c.id !== "todos")
        .map((c) => `<option value="${c.id}">${c.icono} ${c.nombre}</option>`)
        .join("");
    }
  }

  function renderKPIsYReservas() {
    const pendientes = AdminState.reservas.filter((r) => r.estado === "pendiente");
    const deliveryActivos = (AdminState.pedidosDelivery || []).filter((p) =>
      ["pendiente", "en_preparacion"].includes(p.estado)
    );
    const totalMesas = AdminState.mesas.length || 14;

    // Evaluar cuántas mesas están rojas en el horario de inspección actual
    let mesasRojas = 0;
    AdminState.mesas.forEach((m) => {
      const estado = evaluarMesaEnHorarioAdmin(m);
      if (!estado.disponible) mesasRojas++;
    });

    const mesasVerdes = Math.max(0, totalMesas - mesasRojas);
    const tarifa = Number(AdminState.config?.tarifa_pool_usd || 6.99);

    const totalPendientesBadge = pendientes.length + deliveryActivos.length;
    setText("badge-pendientes-count", String(totalPendientesBadge));
    const badgeMobile = document.getElementById("badge-pendientes-mobile");
    if (badgeMobile) {
      badgeMobile.textContent = String(totalPendientesBadge);
      badgeMobile.style.display = totalPendientesBadge > 0 ? "inline-flex" : "none";
    }
    setText("kpi-pendientes", String(pendientes.length));
    setText("kpi-delivery-pendientes", String(deliveryActivos.length));
    setText("kpi-ocupadas", `${mesasRojas} ocup. / ${mesasVerdes} libres`);
    setText("kpi-disponibles", `${mesasVerdes} / ${totalMesas}`);
    setText("kpi-tarifa-pool", `${Utils.formatUSD(tarifa)} / h`);

    // Filtrar lista de tarjetas de reserva
    const listContainer = document.getElementById("admin-reservations-list");
    if (!listContainer) return;

    let filtradas = [...AdminState.reservas];
    if (AdminState.estadoFiltro === "activas") {
      filtradas = filtradas.filter((r) => ["pendiente", "confirmada", "en_curso"].includes(r.estado));
    } else if (AdminState.estadoFiltro !== "todas") {
      filtradas = filtradas.filter((r) => r.estado === AdminState.estadoFiltro);
    }

    // Ordenar: primero pendientes ("Nueva Reserva"), luego por hora de llegada
    filtradas.sort((a, b) => {
      if (a.estado === "pendiente" && b.estado !== "pendiente") return -1;
      if (a.estado !== "pendiente" && b.estado === "pendiente") return 1;
      return new Date(a.inicio_ts) - new Date(b.inicio_ts);
    });

    setText("ui-admin-res-count", `${filtradas.length} ${filtradas.length === 1 ? "reserva" : "reservas"}`);

    if (filtradas.length === 0) {
      listContainer.innerHTML = `
        <div style="text-align: center; padding: 36px 18px; background: var(--bg-card); border-radius: var(--radius-md); border: 1px dashed var(--border-subtle);">
          <div style="font-size: 2rem; margin-bottom: 8px;">🎱</div>
          <strong style="color: var(--gold-bright); display: block; margin-bottom: 4px;">Sin reservas en este filtro</strong>
          <span style="font-size: 0.84rem; color: var(--text-muted);">Las nuevas solicitudes aparecerán aquí en tiempo real sin recargar la página.</span>
        </div>
      `;
      return;
    }

    listContainer.innerHTML = filtradas
      .map((res) => {
        const esNueva = res.estado === "pendiente";
        const esActiva = ["pendiente", "confirmada", "en_curso"].includes(res.estado);
        const horaLlegada12 = Utils.formatHora12(res.hora_llegada);
        const finDate = new Date(res.fin_ts);
        const finH = String(finDate.getHours()).padStart(2, "0");
        const finM = String(finDate.getMinutes()).padStart(2, "0");
        const horaSalida12 = Utils.formatHora12(`${finH}:${finM}`);

        const esPool = res.tipo_mesa === "pool";
        const montoPool = Number(res.monto_estimado_usd || 0);
        const abono50 = montoPool * 0.5;

        const etiquetaTipo = esPool
          ? `🎱 Pool (${res.duracion_horas}h · ${Utils.formatUSD(montoPool)} · Abono 50%: ${Utils.formatUSD(abono50)})`
          : `🍽️ Comida (${res.duracion_horas}h fijas)`;

        // Mensaje de confirmación por WhatsApp prellenado para el cliente
        const lineaAbonoPool = esPool
          ? `\n💳 *Abono requerido para mesa de Pool (50%):* ${Utils.formatUSD(abono50)} (Total: ${Utils.formatUSD(montoPool)})`
          : "";
        const msgConfirmWA = `Hola *${res.cliente_nombre}*, te escribimos de *El Caballero del Pool* (Alta Vista, PZO). 🎱\n\n✅ *¡Tu mesa ${res.mesa_codigo} está CONFIRMADA para el ${res.fecha} a las ${horaLlegada12}!*\n⏱️ Reserva activa hasta las ${horaSalida12}.${lineaAbonoPool}\n\nTe esperamos puntual a tu hora de llegada.`;
        const waUrl = Utils.buildWhatsAppURL(res.cliente_telefono, msgConfirmWA);

        return `
          <article class="res-admin-card ${esNueva ? "is-new" : ""}">
            <div class="res-card-top">
              <div style="display: flex; align-items: center; gap: 10px;">
                <span style="font-family: var(--font-display); font-size: 1.2rem; font-weight: 800; color: var(--gold-bright); background: #0A0A0A; border: 1px solid var(--gold-primary); padding: 4px 12px; border-radius: 8px;">
                  ${escapeHTML(res.mesa_codigo)}
                </span>
                <div>
                  <strong style="font-size: 1rem; color: var(--text-white); display: block;">
                    ${escapeHTML(res.cliente_nombre)}
                  </strong>
                  <span style="font-size: 0.8rem; color: var(--text-muted);">
                    📱 ${escapeHTML(res.cliente_telefono)} · 👥 ${res.personas} pers.
                  </span>
                </div>
              </div>

              <div style="display: flex; align-items: center; gap: 8px;">
                ${esNueva ? `<span class="monday-badge" style="font-size: 0.7rem;">★ NUEVA RESERVA</span>` : ""}
                <span class="res-status-badge ${res.estado}">${res.estado.toUpperCase()}</span>
              </div>
            </div>

            <div class="res-meta-grid">
              <div class="res-meta-item">
                <small>Tipo y Duración</small>
                <strong>${etiquetaTipo}</strong>
              </div>
              <div class="res-meta-item">
                <small>Fecha</small>
                <strong>${escapeHTML(res.fecha)}</strong>
              </div>
              <div class="res-meta-item">
                <small>Hora Exacta de Llegada</small>
                <strong style="color: var(--gold-bright);">${horaLlegada12}</strong>
              </div>
              <div class="res-meta-item">
                <small>Liberación Automática</small>
                <strong style="color: var(--table-green);">${horaSalida12}</strong>
              </div>
            </div>

            ${
              res.notas
                ? `<p style="font-size: 0.8rem; color: var(--text-light); background: rgba(212,175,55,0.08); padding: 7px 10px; border-radius: 6px; margin-bottom: 10px;">
                     📝 <strong>Nota:</strong> ${escapeHTML(res.notas)}
                   </p>`
                : ""
            }

            <div class="res-actions-row">
              ${
                res.estado === "pendiente"
                  ? `<button type="button" class="btn-sm accept" data-action="confirmar" data-id="${res.id}">
                       ✔ Aceptar Reserva
                     </button>`
                  : ""
              }

              ${
                esActiva
                  ? `<a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="btn-sm whatsapp">
                       💬 Notificar por WhatsApp
                     </a>
                     <button type="button" class="btn-sm extend" data-action="extender" data-id="${res.id}" title="Sumar 1 hora adicional al tiempo en rojo">
                       ⏱️ Extender +1 Hora
                     </button>
                     <button type="button" class="btn-sm release" data-action="liberar" data-id="${res.id}" title="Pasar la mesa a verde inmediatamente">
                       🟢 Liberar Mesa Ahora
                     </button>
                     <button type="button" class="btn-sm reject" data-action="rechazar" data-id="${res.id}">
                       ✕ Rechazar / Cancelar
                     </button>`
                  : `<span style="font-size: 0.78rem; color: var(--text-muted);">Mesa liberada (Disponible en verde)</span>`
              }
              <button type="button" class="btn-sm reject" data-action="eliminar" data-id="${res.id}" title="Eliminar esta reserva permanentemente">
                🗑️ Eliminar
              </button>
            </div>
          </article>
        `;
      })
      .join("");

    // Vincular eventos de botones de acción rápida
    listContainer.querySelectorAll("[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.getAttribute("data-action");
        const id = btn.getAttribute("data-id");
        await ejecutarAccionRapidaReserva(action, id);
      });
    });
  }

  async function ejecutarAccionRapidaReserva(action, reservaId) {
    try {
      if (action === "confirmar") {
        await window.CaballeroDB.actualizarEstadoReserva(reservaId, "confirmada");
        mostrarToast("Reserva confirmada. La mesa permanece bloqueada en rojo en ese horario.", "success");
      } else if (action === "rechazar") {
        await window.CaballeroDB.actualizarEstadoReserva(reservaId, "cancelada");
        mostrarToast("Reserva cancelada. La mesa ha pasado a verde (Disponible) en tiempo real.", "info");
      } else if (action === "extender") {
        const res = await window.CaballeroDB.extenderReservaHora(reservaId, 1);
        mostrarToast(res.mensaje || "Tiempo extendido +1 hora en rojo.", "success");
      } else if (action === "liberar") {
        const res = await window.CaballeroDB.liberarMesaAhora(reservaId);
        mostrarToast(res.mensaje || "Mesa liberada a verde inmediatamente.", "success");
      } else if (action === "eliminar") {
        if (!confirm("¿Eliminar esta reserva permanentemente?")) return;
        await window.CaballeroDB.eliminarReserva(reservaId);
        mostrarToast("Reserva eliminada.", "info");
      }

      await recargarReservasYMesaMapa(false);
    } catch (err) {
      mostrarToast("Error al actualizar reserva: " + err.message, "error");
    }
  }

  // Renderizado y acciones rápidas de Pedidos de Delivery y Retiro en Vivo
  function renderPedidosDeliveryAdmin() {
    const container = document.getElementById("admin-delivery-list");
    if (!container) return;

    const pedidos = AdminState.pedidosDelivery || [];
    setText(
      "ui-admin-delivery-count",
      `${pedidos.length} ${pedidos.length === 1 ? "pedido" : "pedidos"}`
    );

    if (pedidos.length === 0) {
      container.innerHTML = `
        <div style="text-align: center; padding: 26px 18px; background: var(--bg-card); border-radius: var(--radius-md); border: 1px dashed var(--border-subtle);">
          <div style="font-size: 1.8rem; margin-bottom: 6px;">🛵</div>
          <strong style="color: #38BDF8; display: block; margin-bottom: 4px;">Sin pedidos de Delivery o Retiro recientes</strong>
          <span style="font-size: 0.82rem; color: var(--text-muted);">Cuando un cliente confirme un pedido en la web, recibirás una notificación sonora y visual aquí al instante.</span>
        </div>
      `;
      return;
    }

    container.innerHTML = pedidos
      .slice(0, 30)
      .map((ped) => {
        const esNuevo = ped.estado === "pendiente";
        const esActivo = ["pendiente", "en_preparacion", "enviado"].includes(ped.estado);
        const esRetiro = ped.modalidad === "retiro";
        const items = Array.isArray(ped.items) ? ped.items : [];
        const resumenItems = items
          .map((it) => `${it.cantidad}x ${escapeHTML(it.nombre)} (${Utils.formatUSD(it.cantidad * it.precio_usd)})`)
          .join(" · ");
        const fechaStr = ped.created_at
          ? new Date(ped.created_at).toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" })
          : "";

        const msgWA = `Hola *${ped.cliente_nombre}*, te escribimos de *El Caballero del Pool* (Alta Vista, PZO). 🍔\n\n✅ *Hemos recibido tu pedido de ${esRetiro ? "Retiro en Local" : "Delivery"}* por un total de *${Utils.formatUSD(ped.subtotal_usd)}*.\nYa lo estamos procesando.`;
        const waUrl = ped.cliente_telefono
          ? Utils.buildWhatsAppURL(ped.cliente_telefono, msgWA)
          : "";

        return `
          <article class="res-admin-card ${esNuevo ? "is-new" : ""}" style="border-color: ${esNuevo ? "#38BDF8" : "var(--border-subtle)"};">
            <div class="res-card-top">
              <div style="display: flex; align-items: center; gap: 10px;">
                <span style="font-family: var(--font-display); font-size: 0.85rem; font-weight: 800; color: #38BDF8; background: #0A0A0A; border: 1px solid #38BDF8; padding: 5px 10px; border-radius: 8px;">
                  ${esRetiro ? "🏪 RETIRO" : "🛵 DELIVERY"}
                </span>
                <div>
                  <strong style="font-size: 1rem; color: var(--text-white); display: block;">
                    ${escapeHTML(ped.cliente_nombre)}
                  </strong>
                  <span style="font-size: 0.8rem; color: var(--text-muted);">
                    ${ped.cliente_telefono ? `📱 ${escapeHTML(ped.cliente_telefono)} · ` : ""}🕒 ${fechaStr}
                  </span>
                </div>
              </div>

              <div style="display: flex; align-items: center; gap: 8px;">
                ${esNuevo ? `<span class="monday-badge" style="font-size: 0.7rem;">★ NUEVO PEDIDO</span>` : ""}
                <strong style="color: var(--gold-bright); font-size: 1.05rem;">${Utils.formatUSD(ped.subtotal_usd)}</strong>
                <span class="res-status-badge ${ped.estado === "entregado" ? "confirmada" : ped.estado}">${ped.estado.replace("_", " ").toUpperCase()}</span>
              </div>
            </div>

            <div style="font-size: 0.84rem; color: var(--text-light); background: rgba(255,255,255,0.03); padding: 9px 12px; border-radius: 8px; margin-bottom: 8px;">
              <strong>🍔 Productos:</strong> ${resumenItems || "Ver detalle"}
              ${
                !esRetiro && ped.direccion
                  ? `<div style="margin-top: 4px; color: #BAE6FD;">🏠 <strong>Dirección:</strong> ${escapeHTML(ped.direccion)}</div>`
                  : ""
              }
              ${
                ped.notas
                  ? `<div style="margin-top: 4px; color: var(--gold-bright);">📝 <strong>Notas:</strong> ${escapeHTML(ped.notas)}</div>`
                  : ""
              }
            </div>

            <div class="res-actions-row">
              ${
                ped.estado === "pendiente"
                  ? `<button type="button" class="btn-sm accept" data-ped-action="en_preparacion" data-ped-id="${ped.id}">
                       ✔ Aceptar / En Preparación
                     </button>`
                  : ""
              }
              ${
                waUrl
                  ? `<a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="btn-sm whatsapp">
                       💬 Contactar Cliente WhatsApp
                     </a>`
                  : ""
              }
              ${
                esActivo
                  ? `<button type="button" class="btn-sm release" data-ped-action="entregado" data-ped-id="${ped.id}">
                       ✅ Marcar Entregado
                     </button>
                     <button type="button" class="btn-sm reject" data-ped-action="cancelado" data-ped-id="${ped.id}">
                       ✕ Cancelar
                     </button>`
                  : `<span style="font-size: 0.76rem; color: var(--text-muted);">Pedido finalizado</span>`
              }
              <button type="button" class="btn-sm reject" data-ped-action="eliminar" data-ped-id="${ped.id}" title="Eliminar este pedido permanentemente">
                🗑️ Eliminar
              </button>
            </div>
          </article>
        `;
      })
      .join("");

    container.querySelectorAll("[data-ped-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nuevoEstado = btn.getAttribute("data-ped-action");
        const id = btn.getAttribute("data-ped-id");
        try {
          if (nuevoEstado === "eliminar") {
            if (!confirm("¿Eliminar este pedido permanentemente?")) return;
            await window.CaballeroDB.eliminarPedidoDelivery(id);
            await recargarPedidosDelivery(false);
            mostrarToast("Pedido eliminado.", "info");
            return;
          }
          await window.CaballeroDB.actualizarEstadoPedidoDelivery(id, nuevoEstado);
          await recargarPedidosDelivery(false);
          mostrarToast(`Estado del pedido actualizado a: ${nuevoEstado.replace("_", " ")}.`, "success");
        } catch (err) {
          mostrarToast("Error al actualizar pedido: " + err.message, "error");
        }
      });
    });
  }

  // ==========================================================================
  // 3. VISTA MINI DEL MAPA DE MESAS EN VIVO (EN EL PANEL ADMIN)
  // ==========================================================================
  function evaluarMesaEnHorarioAdmin(mesa) {
    const duracion = mesa.tipo === "comida" ? Number(AdminState.config?.duracion_comida_horas || 2) : 1;
    const rango = Utils.calcularRangoReserva(
      AdminState.fechaFiltro,
      AdminState.horaInspeccionMapa,
      duracion
    );
    const ahora = new Date();

    // 1. Verificar si está ocupada en el horario exacto de inspección
    let conflicto = AdminState.reservas.find(
      (r) =>
        r.mesa_codigo === mesa.codigo &&
        Utils.reservaSolapaConRango(r, rango.inicioDate, rango.finDate, ahora)
    );

    // 2. Si no coincide con la hora de inspección, verificar si tiene cualquier reserva activa hoy (para que siempre se vea roja en el mapa en vivo)
    let esOtroHorarioDelDia = false;
    if (!conflicto) {
      conflicto = AdminState.reservas.find(
        (r) =>
          r.mesa_codigo === mesa.codigo &&
          ["pendiente", "confirmada", "en_curso"].includes(r.estado) &&
          new Date(r.fin_ts) > ahora
      );
      if (conflicto) esOtroHorarioDelDia = true;
    }

    if (conflicto) {
      const finDate = new Date(conflicto.fin_ts);
      const finH = String(finDate.getHours()).padStart(2, "0");
      const finM = String(finDate.getMinutes()).padStart(2, "0");
      return {
        disponible: false,
        reserva: conflicto,
        esOtroHorarioDelDia,
        horaLlegada12: Utils.formatHora12(conflicto.hora_llegada),
        horaSalida12: Utils.formatHora12(`${finH}:${finM}`)
      };
    }

    return { disponible: true, reserva: null, esOtroHorarioDelDia: false, horaLlegada12: "", horaSalida12: "" };
  }

  function renderMiniMapaEnVivo() {
    const container = document.getElementById("admin-mini-map-container");
    const subtitle = document.getElementById("ui-mini-map-subtitle");
    if (!container) return;

    if (subtitle) {
      subtitle.textContent = `${AdminState.fechaFiltro} · Horario: ${Utils.formatHora12(AdminState.horaInspeccionMapa)}`;
    }

    const mesasPool = AdminState.mesas.filter((m) => m.tipo === "pool");
    const mesasComida = AdminState.mesas.filter((m) => m.tipo === "comida");

    const renderGrillaMini = (lista, titulo) => `
      <div style="background: var(--bg-deep); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 12px;">
        <small style="color: var(--gold-bright); font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; display: block; margin-bottom: 10px;">
          ${titulo}
        </small>
        <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(115px, 1fr)); gap: 8px;">
          ${lista
            .map((m) => {
              const info = evaluarMesaEnHorarioAdmin(m);
              const bg = info.disponible ? "rgba(34, 197, 94, 0.14)" : "rgba(239, 68, 68, 0.22)";
              const border = info.disponible ? "#22C55E" : "#EF4444";
              const dot = info.disponible ? "#22C55E" : "#EF4444";
              const primerNombre = info.reserva ? escapeHTML(info.reserva.cliente_nombre.split(" ")[0]) : "";
              const sub = info.disponible
                ? "DISPONIBLE"
                : info.esOtroHorarioDelDia
                  ? `${primerNombre} (${info.horaLlegada12})`
                  : `${primerNombre} (→${info.horaSalida12})`;

              return `
                <div style="background: ${bg}; border: 1.5px solid ${border}; border-radius: 10px; padding: 9px 10px; display: flex; flex-direction: column; gap: 3px;" title="${info.disponible ? "Disponible" : `Reservada por ${escapeHTML(info.reserva.cliente_nombre)} (${info.horaLlegada12} - ${info.horaSalida12})`}">
                  <div style="display: flex; align-items: center; justify-content: space-between;">
                    <strong style="font-family: var(--font-display); font-size: 0.96rem; color: #FFFFFF;">${m.codigo}</strong>
                    <span style="width: 9px; height: 9px; border-radius: 50%; background: ${dot}; box-shadow: 0 0 8px ${dot};"></span>
                  </div>
                  <span style="font-size: 0.71rem; color: var(--text-light); font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                    ${sub}
                  </span>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;

    container.innerHTML =
      renderGrillaMini(mesasPool, "🎱 Arena de Pool (P1 - P6)") +
      renderGrillaMini(mesasComida, "🍽️ Salón de Comida (M1 - M8)");
  }

  // ==========================================================================
  // 4. MÓDULO 2: GESTOR DE CATÁLOGO (SIN INVENTARIO NI STOCK)
  // ==========================================================================
  function renderCatalogoAdmin() {
    setText("badge-catalogo-count", String((AdminState.productos || []).length));
    const grid = document.getElementById("admin-catalog-grid");
    if (!grid) return;

    const query = AdminState.busquedaCatalogo.toLowerCase().trim();
    const cat = AdminState.categoriaFiltroCatalogo;

    const filtrados = AdminState.productos.filter((p) => {
      if (cat !== "todos" && p.categoria !== cat) return false;
      if (query) {
        const txt = `${p.nombre} ${p.descripcion} ${p.categoria}`.toLowerCase();
        if (!txt.includes(query)) return false;
      }
      return true;
    });

    grid.innerHTML = filtrados
      .map((p) => {
        const catObj = window.CATEGORIAS_MENU.find((c) => c.id === p.categoria);
        const catNombre = catObj ? `${catObj.icono} ${catObj.nombre}` : p.categoria;
        const img =
          p.imagen_url ||
          "https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?auto=format&fit=crop&w=800&q=80";

        return `
          <article class="admin-prod-card">
            <div class="admin-prod-top">
              <img src="${img}" alt="${escapeHTML(p.nombre)}" class="admin-prod-thumb" onerror="this.src='https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=800&q=80'" />
              <div style="flex: 1; min-width: 0;">
                <small style="color: var(--gold-primary); font-weight: 700; font-size: 0.72rem; text-transform: uppercase;">
                  ${escapeHTML(catNombre)}
                </small>
                <h4 style="font-size: 0.98rem; color: var(--text-white); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                  ${escapeHTML(p.nombre)}
                </h4>
                <strong style="font-family: var(--font-display); color: var(--gold-bright); font-size: 1.05rem;">
                  ${Utils.formatUSD(p.precio_usd)}
                </strong>
              </div>
            </div>

            <div class="toggle-row">
              <span>Disponible en Menú</span>
              <label class="switch">
                <input type="checkbox" data-toggle-disp="${p.id}" ${p.disponible ? "checked" : ""} />
                <span class="slider"></span>
              </label>
            </div>

            <div class="toggle-row">
              <span>${p.permite_delivery ? "🛵 Permite Delivery" : "🍸 Solo Consumo en Local"}</span>
              <label class="switch">
                <input type="checkbox" data-toggle-deliv="${p.id}" ${p.permite_delivery ? "checked" : ""} />
                <span class="slider gold-slider"></span>
              </label>
            </div>

            <div style="display: flex; gap: 8px; margin-top: auto;">
              <button type="button" class="btn-sm extend" style="flex: 1; justify-content: center;" data-edit-prod="${p.id}">
                ✏️ Editar
              </button>
              <button type="button" class="btn-sm reject" data-del-prod="${p.id}">
                🗑️
              </button>
            </div>
          </article>
        `;
      })
      .join("");

    // Toggles instantáneos sin abrir modal
    grid.querySelectorAll("[data-toggle-disp]").forEach((chk) => {
      chk.addEventListener("change", async () => {
        const id = chk.getAttribute("data-toggle-disp");
        const prod = AdminState.productos.find((x) => x.id === id);
        if (!prod) return;
        await window.CaballeroDB.guardarProducto({ ...prod, disponible: chk.checked });
        AdminState.productos = await window.CaballeroDB.obtenerProductos();
        renderCatalogoAdmin();
        mostrarToast(
          `"${prod.nombre}" ahora está ${chk.checked ? "Disponible" : "Oculto"} en el menú.`,
          "success"
        );
      });
    });

    grid.querySelectorAll("[data-toggle-deliv]").forEach((chk) => {
      chk.addEventListener("change", async () => {
        const id = chk.getAttribute("data-toggle-deliv");
        const prod = AdminState.productos.find((x) => x.id === id);
        if (!prod) return;
        await window.CaballeroDB.guardarProducto({ ...prod, permite_delivery: chk.checked });
        AdminState.productos = await window.CaballeroDB.obtenerProductos();
        renderCatalogoAdmin();
        mostrarToast(
          `"${prod.nombre}": ${chk.checked ? "Habilitado para Delivery" : "Restringido a Solo Consumo en Local"}.`,
          "success"
        );
      });
    });

    // Botones Editar y Eliminar
    grid.querySelectorAll("[data-edit-prod]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-edit-prod");
        abrirModalProducto(id);
      });
    });

    grid.querySelectorAll("[data-del-prod]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-del-prod");
        const prod = AdminState.productos.find((x) => x.id === id);
        if (!prod) return;
        if (!confirm(`¿Seguro que deseas eliminar "${prod.nombre}" del catálogo?`)) return;
        await window.CaballeroDB.eliminarProducto(id);
        AdminState.productos = await window.CaballeroDB.obtenerProductos();
        renderCatalogoAdmin();
        mostrarToast(`Producto "${prod.nombre}" eliminado.`, "info");
      });
    });
  }

  function actualizarVistaPreviaImagenProducto(src, textoEstado = "✔ Imagen lista para guardar en Supabase") {
    const wrap = document.getElementById("prod-imagen-preview-wrap");
    const img = document.getElementById("prod-imagen-preview");
    const status = document.getElementById("prod-upload-status");
    const hint = document.getElementById("prod-upload-url-hint");
    if (!wrap || !img) return;

    if (src) {
      img.src = src;
      wrap.style.display = "flex";
      if (status) status.textContent = textoEstado;
      if (hint) {
        hint.textContent = src.startsWith("data:") || src.startsWith("blob:")
          ? "Se subirá al bucket 'menu-fotos' de Supabase al guardar"
          : src;
      }
    } else {
      img.removeAttribute("src");
      wrap.style.display = "none";
    }
  }

  function abrirModalProducto(productoId = null) {
    const modal = document.getElementById("modal-producto");
    const title = document.getElementById("modal-prod-title");
    const fileInput = document.getElementById("prod-imagen-file");
    if (fileInput) fileInput.value = "";

    if (productoId) {
      const p = AdminState.productos.find((x) => x.id === productoId);
      if (!p) return;
      if (title) title.textContent = "Editar Producto del Menú";
      document.getElementById("prod-id").value = p.id;
      document.getElementById("prod-nombre").value = p.nombre;
      document.getElementById("prod-categoria").value = p.categoria;
      document.getElementById("prod-precio").value = p.precio_usd;
      document.getElementById("prod-descripcion").value = p.descripcion || "";
      document.getElementById("prod-imagen-url").value = p.imagen_url || "";
      document.getElementById("prod-disponible").checked = Boolean(p.disponible);
      document.getElementById("prod-permite-delivery").checked = Boolean(p.permite_delivery);
      document.getElementById("prod-destacado").checked = Boolean(p.destacado);
      actualizarVistaPreviaImagenProducto(p.imagen_url || "", "✔ Imagen actual del producto");
    } else {
      if (title) title.textContent = "Nuevo Producto del Menú";
      document.getElementById("prod-id").value = "";
      document.getElementById("prod-nombre").value = "";
      document.getElementById("prod-categoria").value = "hamburguesas";
      document.getElementById("prod-precio").value = "";
      document.getElementById("prod-descripcion").value = "";
      document.getElementById("prod-imagen-url").value = "";
      document.getElementById("prod-disponible").checked = true;
      document.getElementById("prod-permite-delivery").checked = true;
      document.getElementById("prod-destacado").checked = false;
      actualizarVistaPreviaImagenProducto("");
    }

    modal?.classList.add("open");
  }

  // ==========================================================================
  // 5. MÓDULO 3: CONFIGURACIÓN GENERAL DEL LOCAL
  // ==========================================================================
  function poblarFormularioConfiguracion() {
    const c = AdminState.config || window.CONFIG;
    setVal("cfg-whatsapp", c.whatsapp || CONFIG.WHATSAPP);
    setVal("cfg-instagram", c.instagram || CONFIG.INSTAGRAM);
    setVal("cfg-tarifa-pool", c.tarifa_pool_usd ?? CONFIG.TARIFA_POOL_USD);
    setVal("cfg-tarifa-ref", c.tarifa_pool_referencia_usd ?? CONFIG.TARIFA_POOL_REFERENCIA_USD);
    setVal("cfg-duracion-comida", c.duracion_comida_horas ?? CONFIG.DURACION_COMIDA_HORAS);
    setVal("cfg-ubicacion", c.ubicacion || CONFIG.UBICACION);
    setVal("cfg-slogan", c.slogan || CONFIG.BIENVENIDA_TEXTO);
    setVal("cfg-horario", c.horario_texto || CONFIG.HORARIO_TEXTO);
    setVal("cfg-aviso-lunes", c.aviso_lunes_texto || CONFIG.AVISO_LUNES_TEXTO);
    setVal("cfg-aviso-iva", c.aviso_iva_texto || CONFIG.AVISO_IVA_TEXTO);
  }

  function setVal(id, val) {
    const el = document.getElementById(id);
    if (el) el.value = val;
  }

  // ==========================================================================
  // 5.5 MÓDULO DE CIERRES DIARIOS (12:00 AM), MENSUALES Y EXPORTACIÓN EXCEL
  // ==========================================================================
  async function cargarYRenderizarCierres() {
    const inpDia = document.getElementById("cierre-dia-fecha");
    const inpMes = document.getElementById("cierre-mes-periodo");
    if (inpDia && !inpDia.value) inpDia.value = AdminState.cierreDiaFecha;
    if (inpMes && !inpMes.value) inpMes.value = AdminState.cierreMesPeriodo;

    const fechaDia = inpDia?.value || AdminState.cierreDiaFecha;
    const periodoMes = inpMes?.value || AdminState.cierreMesPeriodo;

    const [resDia, pedDia, cierresDiarios, cierresMensuales] = await Promise.all([
      window.CaballeroDB.obtenerReservas({ fecha: fechaDia, soloActivas: false }),
      window.CaballeroDB.obtenerPedidosDelivery({ fecha: fechaDia, soloActivas: false }),
      window.CaballeroDB.obtenerCierresDiarios(),
      window.CaballeroDB.obtenerCierresMensuales()
    ]);

    AdminState.cierresDiarios = cierresDiarios;
    AdminState.cierresMensuales = cierresMensuales;

    // KPIs del día seleccionado
    const resValidas = resDia.filter((r) => !["cancelada", "rechazada"].includes(r.estado));
    const ingPoolDia = resValidas
      .filter((r) => r.tipo_mesa === "pool")
      .reduce((a, r) => a + (Number(r.monto_estimado_usd) || 0), 0);
    const pedValidos = pedDia.filter((p) => p.estado !== "cancelado");
    const ingPedDia = pedValidos.reduce((a, p) => a + (Number(p.subtotal_usd) || 0), 0);
    const totalDia = ingPoolDia + ingPedDia;

    const diaKpis = document.getElementById("cierre-dia-kpis");
    if (diaKpis) {
      diaKpis.innerHTML = `
        <div class="kpi-card"><small>Reservas del Día</small><strong style="color: var(--gold-bright);">${resValidas.length}</strong></div>
        <div class="kpi-card"><small>Ingresos Pool</small><strong style="color: #22C55E;">${Utils.formatUSD(ingPoolDia)}</strong></div>
        <div class="kpi-card"><small>Pedidos Delivery/Retiro</small><strong style="color: #38BDF8;">${pedValidos.length} (${Utils.formatUSD(ingPedDia)})</strong></div>
        <div class="kpi-card"><small>Total General del Día</small><strong style="color: var(--gold-bright);">${Utils.formatUSD(totalDia)}</strong></div>
      `;
    }

    // KPIs del mes seleccionado (sumando cierres diarios + hoy si corresponde)
    const cierresDelMes = cierresDiarios.filter((c) => String(c.fecha || "").startsWith(periodoMes));
    const totalResMes = cierresDelMes.reduce((a, c) => a + (Number(c.total_reservas) || 0), 0);
    const ingPoolMes = cierresDelMes.reduce((a, c) => a + (Number(c.ingresos_pool_usd) || 0), 0);
    const totalPedMes = cierresDelMes.reduce((a, c) => a + (Number(c.total_pedidos_delivery) || 0), 0);
    const ingPedMes = cierresDelMes.reduce((a, c) => a + (Number(c.ingresos_delivery_usd) || 0), 0);
    const totalMes = ingPoolMes + ingPedMes;

    const mesKpis = document.getElementById("cierre-mes-kpis");
    if (mesKpis) {
      mesKpis.innerHTML = `
        <div class="kpi-card"><small>Días Cerrados (${periodoMes})</small><strong style="color: #38BDF8;">${cierresDelMes.length}</strong></div>
        <div class="kpi-card"><small>Reservas del Mes</small><strong style="color: var(--gold-bright);">${totalResMes} (${Utils.formatUSD(ingPoolMes)})</strong></div>
        <div class="kpi-card"><small>Delivery / Retiro Mes</small><strong style="color: #38BDF8;">${totalPedMes} (${Utils.formatUSD(ingPedMes)})</strong></div>
        <div class="kpi-card"><small>Total Acumulado Mes</small><strong style="color: #22C55E;">${Utils.formatUSD(totalMes)}</strong></div>
      `;
    }

    // Historial de Cierres Diarios
    const listDia = document.getElementById("lista-cierres-diarios");
    if (listDia) {
      listDia.innerHTML = cierresDiarios.length
        ? cierresDiarios
            .map(
              (c) => `
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--bg-deep); border: 1px solid var(--border-subtle); border-radius: 10px; padding: 10px 12px; flex-wrap: wrap;">
                <div>
                  <strong style="color: var(--gold-bright);">${escapeHTML(c.fecha)}</strong>
                  <span style="font-size: 0.72rem; color: var(--text-muted); margin-left: 6px;">(${c.tipo === "automatico" ? "Automático 12:00 AM" : "Manual"})</span>
                  <div style="font-size: 0.78rem; color: var(--text-light);">
                    🎱 Reservas: ${c.total_reservas} (${Utils.formatUSD(c.ingresos_pool_usd)}) · 🛵 Pedidos: ${c.total_pedidos_delivery} (${Utils.formatUSD(c.ingresos_delivery_usd)})
                  </div>
                </div>
                <div style="display: flex; align-items: center; gap: 8px;">
                  <strong style="color: #22C55E;">${Utils.formatUSD(c.total_general_usd)}</strong>
                  <button type="button" class="btn-sm whatsapp" data-excel-dia="${escapeHTML(c.fecha)}">📥 Excel</button>
                </div>
              </div>`
            )
            .join("")
        : `<p style="font-size: 0.82rem; color: var(--text-muted);">Aún no hay cierres diarios archivados. Al llegar las 12:00 AM o pulsar "Cerrar Día" aparecerán aquí.</p>`;

      listDia.querySelectorAll("[data-excel-dia]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const f = btn.getAttribute("data-excel-dia");
          const c = AdminState.cierresDiarios.find((x) => x.fecha === f);
          if (c) descargarExcelCierreDiario(c);
        });
      });
    }

    // Historial de Cierres Mensuales
    const listMes = document.getElementById("lista-cierres-mensuales");
    if (listMes) {
      listMes.innerHTML = cierresMensuales.length
        ? cierresMensuales
            .map(
              (m) => `
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--bg-deep); border: 1px solid var(--border-subtle); border-radius: 10px; padding: 10px 12px; flex-wrap: wrap;">
                <div>
                  <strong style="color: #38BDF8;">Mes ${escapeHTML(m.periodo)}</strong>
                  <span style="font-size: 0.72rem; color: var(--text-muted); margin-left: 6px;">(${m.dias_cerrados} días)</span>
                  <div style="font-size: 0.78rem; color: var(--text-light);">
                    🎱 Reservas: ${m.total_reservas} (${Utils.formatUSD(m.ingresos_pool_usd)}) · 🛵 Pedidos: ${m.total_pedidos_delivery} (${Utils.formatUSD(m.ingresos_delivery_usd)})
                  </div>
                </div>
                <div style="display: flex; align-items: center; gap: 8px;">
                  <strong style="color: #22C55E;">${Utils.formatUSD(m.total_general_usd)}</strong>
                  <button type="button" class="btn-sm whatsapp" data-excel-mes="${escapeHTML(m.periodo)}">📥 Excel</button>
                </div>
              </div>`
            )
            .join("")
        : `<p style="font-size: 0.82rem; color: var(--text-muted);">Aún no hay cierres mensuales guardados.</p>`;

      listMes.querySelectorAll("[data-excel-mes]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const p = btn.getAttribute("data-excel-mes");
          const m = AdminState.cierresMensuales.find((x) => x.periodo === p);
          if (m) descargarExcelCierreMensual(m);
        });
      });
    }
  }

  function dispararDescargaExcelHTML(nombreArchivo, contenidoHTML) {
    const plantilla = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="UTF-8" />
        <style>
          body { font-family: Calibri, Arial, sans-serif; color: #111827; }
          table { border-collapse: collapse; width: 100%; margin-bottom: 18px; }
          th, td { border: 1px solid #CBD5E1; padding: 8px 10px; font-size: 11pt; }
          .banner { background: #111111; color: #F5C542; font-size: 16pt; font-weight: bold; text-align: center; padding: 14px; border: 2px solid #D4AF37; }
          .subbanner { background: #1F2937; color: #F9FAFB; font-size: 10pt; text-align: center; padding: 6px; }
          .sec-title { background: #D4AF37; color: #0A0A0A; font-weight: bold; font-size: 12pt; text-align: left; }
          .sec-title-blue { background: #0284C7; color: #FFFFFF; font-weight: bold; font-size: 12pt; text-align: left; }
          .th-dark { background: #1E293B; color: #F5C542; font-weight: bold; text-align: center; }
          .zebra { background: #F8FAFC; }
          .money { text-align: right; font-weight: bold; color: #15803D; }
          .total-row { background: #FEF9C3; font-weight: bold; color: #0A0A0A; font-size: 11.5pt; }
          .badge-ok { background: #DCFCE7; color: #166534; font-weight: bold; text-align: center; }
          .badge-warn { background: #FEF3C7; color: #92400E; font-weight: bold; text-align: center; }
          .badge-cancel { background: #FEE2E2; color: #991B1B; font-weight: bold; text-align: center; }
        </style>
      </head>
      <body>${contenidoHTML}</body>
      </html>`;
    const blob = new Blob(["\ufeff" + plantilla], { type: "application/vnd.ms-excel;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = nombreArchivo;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function descargarExcelCierreDiario(cierre) {
    const reservas = Array.isArray(cierre.detalle_reservas) ? cierre.detalle_reservas : [];
    const pedidos = Array.isArray(cierre.detalle_pedidos) ? cierre.detalle_pedidos : [];

    const filasRes = reservas.length
      ? reservas
          .map((r, i) => {
            const esPool = r.tipo_mesa === "pool";
            const total = Number(r.monto_estimado_usd || 0);
            const abono50 = esPool ? total * 0.5 : 0;
            const clsEst = ["confirmada", "finalizada", "en_curso"].includes(r.estado)
              ? "badge-ok"
              : ["cancelada", "rechazada"].includes(r.estado)
                ? "badge-cancel"
                : "badge-warn";
            return `
              <tr class="${i % 2 === 1 ? "zebra" : ""}">
                <td style="text-align:center;font-weight:bold;">${escapeHTML(r.mesa_codigo)}</td>
                <td>${esPool ? "Mesa de Pool" : "Mesa de Comida"}</td>
                <td>${escapeHTML(r.cliente_nombre)}</td>
                <td>${escapeHTML(r.cliente_telefono)}</td>
                <td style="text-align:center;">${Utils.formatHora12(r.hora_llegada)}</td>
                <td style="text-align:center;">${r.duracion_horas}h</td>
                <td class="money">${Utils.formatUSD(total)}</td>
                <td class="money">${esPool ? Utils.formatUSD(abono50) : "$0.00"}</td>
                <td>WhatsApp</td>
                <td class="${clsEst}">${escapeHTML(String(r.estado || "").toUpperCase())}</td>
              </tr>`;
          })
          .join("")
      : `<tr><td colspan="10" style="text-align:center;color:#64748B;">Sin reservas registradas en esta fecha.</td></tr>`;

    const filasPed = pedidos.length
      ? pedidos
          .map((p, i) => {
            const itemsTxt = (Array.isArray(p.items) ? p.items : [])
              .map((it) => `${it.cantidad}x ${it.nombre}`)
              .join(", ");
            const clsEst = p.estado === "entregado" ? "badge-ok" : p.estado === "cancelado" ? "badge-cancel" : "badge-warn";
            return `
              <tr class="${i % 2 === 1 ? "zebra" : ""}">
                <td>${p.created_at ? new Date(p.created_at).toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" }) : ""}</td>
                <td>${escapeHTML(p.cliente_nombre)}</td>
                <td>${escapeHTML(p.cliente_telefono || "-")}</td>
                <td style="text-align:center;">${p.modalidad === "retiro" ? "Retiro en Local" : "Delivery"}</td>
                <td>${escapeHTML(p.direccion || "Alta Vista")}</td>
                <td>${escapeHTML(itemsTxt)}</td>
                <td class="money">${Utils.formatUSD(p.subtotal_usd)}</td>
                <td>WhatsApp</td>
                <td class="${clsEst}">${escapeHTML(String(p.estado || "").toUpperCase())}</td>
              </tr>`;
          })
          .join("")
      : `<tr><td colspan="9" style="text-align:center;color:#64748B;">Sin pedidos de Delivery o Retiro en esta fecha.</td></tr>`;

    const html = `
      <table>
        <tr><td colspan="10" class="banner">EL CABALLERO DEL POOL · GENTLEMAN POOL BAR — CIERRE DIARIO (${escapeHTML(cierre.fecha)})</td></tr>
        <tr><td colspan="10" class="subbanner">Alta Vista, Puerto Ordaz · @gentlmanpool.pzo · Todos los pagos coordinados por WhatsApp · Cerrado por: ${escapeHTML(cierre.cerrado_por || "Sistema")}</td></tr>
      </table>

      <table>
        <tr><td colspan="4" class="sec-title">RESUMEN EJECUTIVO DEL DÍA</td></tr>
        <tr>
          <th class="th-dark">Concepto</th>
          <th class="th-dark">Cantidad</th>
          <th class="th-dark">Método de Pago</th>
          <th class="th-dark">Monto USD</th>
        </tr>
        <tr><td>Mesas de Pool Reservadas</td><td style="text-align:center;">${cierre.total_reservas_pool || 0}</td><td style="text-align:center;">WhatsApp (50% Abono)</td><td class="money">${Utils.formatUSD(cierre.ingresos_pool_usd)}</td></tr>
        <tr class="zebra"><td>Mesas de Comida Reservadas</td><td style="text-align:center;">${cierre.total_reservas_comida || 0}</td><td style="text-align:center;">Consumo en Local</td><td class="money">$0.00</td></tr>
        <tr><td>Pedidos de Delivery / Retiro</td><td style="text-align:center;">${cierre.total_pedidos_delivery || 0}</td><td style="text-align:center;">WhatsApp</td><td class="money">${Utils.formatUSD(cierre.ingresos_delivery_usd)}</td></tr>
        <tr class="total-row"><td colspan="3">TOTAL GENERAL DEL DÍA (${escapeHTML(cierre.fecha)})</td><td class="money">${Utils.formatUSD(cierre.total_general_usd)}</td></tr>
      </table>

      <table>
        <tr><td colspan="10" class="sec-title">DETALLE DE RESERVAS DE MESAS (POOL Y COMIDA)</td></tr>
        <tr>
          <th class="th-dark">Mesa</th><th class="th-dark">Tipo</th><th class="th-dark">Cliente</th><th class="th-dark">Teléfono</th>
          <th class="th-dark">Llegada</th><th class="th-dark">Horas</th><th class="th-dark">Total USD</th><th class="th-dark">Abono 50% Pool</th>
          <th class="th-dark">Pago</th><th class="th-dark">Estado</th>
        </tr>
        ${filasRes}
      </table>

      <table>
        <tr><td colspan="9" class="sec-title-blue">DETALLE DE PEDIDOS DELIVERY Y RETIRO</td></tr>
        <tr>
          <th class="th-dark">Hora</th><th class="th-dark">Cliente</th><th class="th-dark">Teléfono</th><th class="th-dark">Modalidad</th>
          <th class="th-dark">Dirección</th><th class="th-dark">Productos</th><th class="th-dark">Total USD</th>
          <th class="th-dark">Pago</th><th class="th-dark">Estado</th>
        </tr>
        ${filasPed}
      </table>
    `;

    dispararDescargaExcelHTML(`Cierre_Diario_ElCaballeroDelPool_${cierre.fecha}.xls`, html);
    mostrarToast(`Excel del cierre diario (${cierre.fecha}) descargado.`, "success");
  }

  function descargarExcelCierreMensual(cierreMes) {
    const dias = Array.isArray(cierreMes.resumen_dias) ? cierreMes.resumen_dias : [];
    const filas = dias.length
      ? dias
          .map(
            (d, i) => `
            <tr class="${i % 2 === 1 ? "zebra" : ""}">
              <td style="text-align:center;font-weight:bold;">${escapeHTML(d.fecha)}</td>
              <td style="text-align:center;">${d.total_reservas || 0}</td>
              <td class="money">${Utils.formatUSD(d.ingresos_pool_usd)}</td>
              <td style="text-align:center;">${d.total_pedidos_delivery || 0}</td>
              <td class="money">${Utils.formatUSD(d.ingresos_delivery_usd)}</td>
              <td class="money">${Utils.formatUSD(d.total_general_usd)}</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="6" style="text-align:center;color:#64748B;">Sin días cerrados en este período.</td></tr>`;

    const html = `
      <table>
        <tr><td colspan="6" class="banner">EL CABALLERO DEL POOL · GENTLEMAN POOL BAR — CIERRE MENSUAL (${escapeHTML(cierreMes.periodo)})</td></tr>
        <tr><td colspan="6" class="subbanner">Alta Vista, Puerto Ordaz · Todos los pagos coordinados vía WhatsApp · Días cerrados: ${cierreMes.dias_cerrados || 0}</td></tr>
      </table>

      <table>
        <tr><td colspan="6" class="sec-title">RESUMEN DÍA POR DÍA DEL MES ${escapeHTML(cierreMes.periodo)}</td></tr>
        <tr>
          <th class="th-dark">Fecha</th>
          <th class="th-dark">Total Reservas</th>
          <th class="th-dark">Ingresos Pool (USD)</th>
          <th class="th-dark">Pedidos Delivery/Retiro</th>
          <th class="th-dark">Ingresos Delivery (USD)</th>
          <th class="th-dark">Total Día (USD)</th>
        </tr>
        ${filas}
        <tr class="total-row">
          <td>TOTAL DEL MES (${escapeHTML(cierreMes.periodo)})</td>
          <td style="text-align:center;">${cierreMes.total_reservas || 0}</td>
          <td class="money">${Utils.formatUSD(cierreMes.ingresos_pool_usd)}</td>
          <td style="text-align:center;">${cierreMes.total_pedidos_delivery || 0}</td>
          <td class="money">${Utils.formatUSD(cierreMes.ingresos_delivery_usd)}</td>
          <td class="money">${Utils.formatUSD(cierreMes.total_general_usd)}</td>
        </tr>
      </table>
    `;

    dispararDescargaExcelHTML(`Cierre_Mensual_ElCaballeroDelPool_${cierreMes.periodo}.xls`, html);
    mostrarToast(`Excel del cierre mensual (${cierreMes.periodo}) descargado.`, "success");
  }

  // ==========================================================================
  // 6. EVENTOS DE NAVEGACIÓN Y FORMULARIOS DEL PANEL ADMIN
  // ==========================================================================
  function bindEventosAdminUI() {
    // Cambio entre los 4 módulos del Panel Admin
    document.querySelectorAll(".admin-tab-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        document.querySelectorAll(".admin-tab-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");

        const mod = btn.getAttribute("data-module");
        AdminState.moduloActivo = mod;

        document.getElementById("mod-reservas").style.display = mod === "reservas" ? "block" : "none";
        const modCierres = document.getElementById("mod-cierres");
        if (modCierres) modCierres.style.display = mod === "cierres" ? "block" : "none";
        document.getElementById("mod-catalogo").style.display = mod === "catalogo" ? "block" : "none";
        document.getElementById("mod-configuracion").style.display =
          mod === "configuracion" ? "block" : "none";

        if (mod === "cierres") {
          await cargarYRenderizarCierres();
        }
        cerrarMenuMovilAdmin();
      });
    });

    // Menú desplegable premium en celular (abrir / cerrar barra superior)
    const btnMenuToggle = document.getElementById("btn-admin-menu-toggle");
    const menuDrawer = document.getElementById("admin-topbar-drawer");
    const menuToggleLabel = document.getElementById("admin-mobile-toggle-label");
    const topbarEl = document.getElementById("admin-topbar");

    function setMenuMovilAbierto(abierto) {
      if (!menuDrawer || !btnMenuToggle) return;
      menuDrawer.classList.toggle("open", abierto);
      btnMenuToggle.classList.toggle("is-open", abierto);
      btnMenuToggle.setAttribute("aria-expanded", String(abierto));
      if (menuToggleLabel) {
        menuToggleLabel.textContent = abierto ? "Cerrar" : "Menú";
      }
    }

    function cerrarMenuMovilAdmin() {
      setMenuMovilAbierto(false);
    }

    btnMenuToggle?.addEventListener("click", (e) => {
      e.stopPropagation();
      const estaAbierto = menuDrawer?.classList.contains("open");
      setMenuMovilAbierto(!estaAbierto);
    });

    document.addEventListener("click", (e) => {
      if (!menuDrawer?.classList.contains("open")) return;
      if (topbarEl && !topbarEl.contains(e.target)) {
        cerrarMenuMovilAdmin();
      }
    });

    // Eventos del Módulo de Cierres y Excel
    document.getElementById("cierre-dia-fecha")?.addEventListener("change", async (e) => {
      AdminState.cierreDiaFecha = e.target.value;
      await cargarYRenderizarCierres();
    });

    document.getElementById("cierre-mes-periodo")?.addEventListener("change", async (e) => {
      AdminState.cierreMesPeriodo = e.target.value;
      await cargarYRenderizarCierres();
    });

    document.getElementById("btn-ejecutar-cierre-dia")?.addEventListener("click", async () => {
      const f = document.getElementById("cierre-dia-fecha")?.value || Utils.getHoyISO();
      await window.CaballeroDB.ejecutarCierreDiario(f, "manual", AdminState.usuarioNombre);
      await cargarYRenderizarCierres();
      mostrarToast(`✅ Cierre diario del ${f} guardado en Supabase.`, "success");
    });

    document.getElementById("btn-excel-cierre-dia")?.addEventListener("click", async () => {
      const f = document.getElementById("cierre-dia-fecha")?.value || Utils.getHoyISO();
      const cierre = await window.CaballeroDB.ejecutarCierreDiario(f, "manual", AdminState.usuarioNombre);
      await cargarYRenderizarCierres();
      descargarExcelCierreDiario(cierre);
    });

    document.getElementById("btn-ejecutar-cierre-mes")?.addEventListener("click", async () => {
      const p = document.getElementById("cierre-mes-periodo")?.value || Utils.getHoyISO().slice(0, 7);
      await window.CaballeroDB.ejecutarCierreMensual(p, "manual", AdminState.usuarioNombre);
      await cargarYRenderizarCierres();
      mostrarToast(`✅ Cierre mensual de ${p} guardado en Supabase.`, "success");
    });

    document.getElementById("btn-excel-cierre-mes")?.addEventListener("click", async () => {
      const p = document.getElementById("cierre-mes-periodo")?.value || Utils.getHoyISO().slice(0, 7);
      const cierreMes = await window.CaballeroDB.ejecutarCierreMensual(p, "manual", AdminState.usuarioNombre);
      await cargarYRenderizarCierres();
      descargarExcelCierreMensual(cierreMes);
    });

    // Toggle de notificaciones del navegador (Reservas y Delivery)
    const btnBrowserNotif = document.getElementById("btn-toggle-browser-notif");
    btnBrowserNotif?.addEventListener("click", async () => {
      if (typeof Notification !== "undefined" && Notification.permission !== "granted") {
        await solicitarPermisoNotificacionesNavegador(true);
        return;
      }
      AdminState.notificacionesNavegadorActivas = !AdminState.notificacionesNavegadorActivas;
      actualizarBotonNotificacionesUI();
      mostrarToast(
        AdminState.notificacionesNavegadorActivas
          ? "Notificaciones para Reservas y Delivery ACTIVADAS."
          : "Notificaciones del navegador silenciadas.",
        "info"
      );
    });

    // Toggle de sonido de notificaciones
    const btnSound = document.getElementById("btn-toggle-sound");
    btnSound?.addEventListener("click", () => {
      AdminState.sonidoActivo = !AdminState.sonidoActivo;
      btnSound.textContent = AdminState.sonidoActivo ? "🔊 Sonido: ON" : "🔇 Sonido: OFF";
    });

    // Botones Vaciar Reservas y Vaciar Pedidos (dejar todo limpio en 0)
    document.getElementById("btn-vaciar-reservas")?.addEventListener("click", async () => {
      if (!confirm("¿Seguro que deseas eliminar TODAS las reservas y dejar la lista vacía?")) return;
      try {
        await window.CaballeroDB.vaciarReservas();
        await recargarReservasYMesaMapa(false);
        mostrarToast("Todas las reservas fueron eliminadas.", "success");
      } catch (err) {
        mostrarToast("Error al vaciar reservas: " + err.message, "error");
      }
    });

    document.getElementById("btn-vaciar-pedidos")?.addEventListener("click", async () => {
      if (!confirm("¿Seguro que deseas eliminar TODOS los pedidos de Delivery/Retiro y dejar la lista vacía?")) return;
      try {
        await window.CaballeroDB.vaciarPedidosDelivery();
        await recargarPedidosDelivery(false);
        mostrarToast("Todos los pedidos fueron eliminados.", "success");
      } catch (err) {
        mostrarToast("Error al vaciar pedidos: " + err.message, "error");
      }
    });

    // Filtros del Centro de Reservas
    document.getElementById("admin-filtro-fecha")?.addEventListener("change", async (e) => {
      AdminState.fechaFiltro = e.target.value;
      await recargarReservasYMesaMapa(false);
    });

    document.getElementById("admin-filtro-hora-mapa")?.addEventListener("change", (e) => {
      AdminState.horaInspeccionMapa = e.target.value;
      renderKPIsYReservas();
      renderMiniMapaEnVivo();
    });

    document.getElementById("admin-filtro-estado")?.addEventListener("change", (e) => {
      AdminState.estadoFiltro = e.target.value;
      renderKPIsYReservas();
    });

    // Buscador y filtro del Gestor de Catálogo
    document.getElementById("admin-catalog-search")?.addEventListener("input", (e) => {
      AdminState.busquedaCatalogo = e.target.value;
      renderCatalogoAdmin();
    });

    document.getElementById("admin-catalog-cat-filter")?.addEventListener("change", (e) => {
      AdminState.categoriaFiltroCatalogo = e.target.value;
      renderCatalogoAdmin();
    });

    // Modal Nuevo / Editar Producto
    document.getElementById("btn-nuevo-producto")?.addEventListener("click", () => {
      abrirModalProducto(null);
    });

    const cerrarModalProd = () => document.getElementById("modal-producto")?.classList.remove("open");
    document.getElementById("btn-close-modal-prod")?.addEventListener("click", cerrarModalProd);
    document.getElementById("btn-cancel-prod")?.addEventListener("click", cerrarModalProd);

    // Al cambiar categoría en el modal, ajustar sugerencia de permite_delivery automáticamente
    document.getElementById("prod-categoria")?.addEventListener("change", (e) => {
      const cat = e.target.value;
      const esBar = ["bebidas_preparadas", "cocteles", "cervezas_licores"].includes(cat);
      const chkDelivery = document.getElementById("prod-permite-delivery");
      if (chkDelivery) {
        chkDelivery.checked = !esBar;
      }
    });

    // Vista previa instantánea al elegir archivo de foto o escribir URL en el modal de producto
    document.getElementById("prod-imagen-file")?.addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) {
        const previewUrl = URL.createObjectURL(f);
        actualizarVistaPreviaImagenProducto(
          previewUrl,
          `📸 Foto "${f.name}" lista para subir a Supabase Storage`
        );
      }
    });

    document.getElementById("prod-imagen-url")?.addEventListener("input", (e) => {
      const url = e.target.value.trim();
      const fileInput = document.getElementById("prod-imagen-file");
      if (!fileInput || !fileInput.files || !fileInput.files[0]) {
        actualizarVistaPreviaImagenProducto(url, "✔ URL de imagen configurada");
      }
    });

    // Guardar Producto (Con subida de foto a Supabase Storage y guardado en Supabase)
    document.getElementById("form-producto-crud")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btnSave = document.getElementById("btn-save-prod");
      if (btnSave) {
        btnSave.disabled = true;
        btnSave.textContent = "Subiendo a Supabase...";
      }

      try {
        let imagenUrl = document.getElementById("prod-imagen-url")?.value.trim() || "";
        const fileInput = document.getElementById("prod-imagen-file");
        if (fileInput && fileInput.files && fileInput.files[0]) {
          imagenUrl = await window.CaballeroDB.subirFotoMenu(fileInput.files[0]);
        }

        const payload = {
          id: document.getElementById("prod-id")?.value || null,
          nombre: document.getElementById("prod-nombre")?.value.trim(),
          categoria: document.getElementById("prod-categoria")?.value,
          precio_usd: Number(document.getElementById("prod-precio")?.value || 0),
          descripcion: document.getElementById("prod-descripcion")?.value.trim(),
          imagen_url: imagenUrl,
          disponible: document.getElementById("prod-disponible")?.checked,
          permite_delivery: document.getElementById("prod-permite-delivery")?.checked,
          destacado: document.getElementById("prod-destacado")?.checked
        };

        await window.CaballeroDB.guardarProducto(payload);
        AdminState.productos = await window.CaballeroDB.obtenerProductos();
        renderCatalogoAdmin();
        cerrarModalProd();
        mostrarToast(`Producto "${payload.nombre}" guardado en Supabase exitosamente.`, "success");
      } catch (err) {
        mostrarToast("Error al guardar producto: " + err.message, "error");
      } finally {
        if (btnSave) {
          btnSave.disabled = false;
          btnSave.textContent = "💾 Guardar Producto";
        }
      }
    });

    // Modal Reserva Manual desde Recepción
    const modalManual = document.getElementById("modal-reserva-manual");
    document.getElementById("btn-nueva-reserva-manual")?.addEventListener("click", () => {
      const selectMesa = document.getElementById("manual-mesa");
      if (selectMesa) {
        selectMesa.innerHTML = AdminState.mesas
          .map((m) => `<option value="${m.codigo}">${m.codigo} — ${m.nombre} (${m.tipo.toUpperCase()})</option>`)
          .join("");
      }
      document.getElementById("manual-fecha").value = AdminState.fechaFiltro;
      document.getElementById("manual-hora").value = AdminState.horaInspeccionMapa;
      modalManual?.classList.add("open");
    });

    document.getElementById("btn-close-modal-manual")?.addEventListener("click", () => {
      modalManual?.classList.remove("open");
    });

    document.getElementById("form-reserva-manual")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const mesa_codigo = document.getElementById("manual-mesa")?.value;
      const personas = Number(document.getElementById("manual-personas")?.value || 4);
      const fecha = document.getElementById("manual-fecha")?.value;
      const hora_llegada = document.getElementById("manual-hora")?.value;
      const duracion_horas = Number(document.getElementById("manual-duracion")?.value || 2);
      const cliente_nombre = document.getElementById("manual-nombre")?.value.trim();
      const cliente_telefono = document.getElementById("manual-telefono")?.value.trim();

      const resp = await window.CaballeroDB.crearReservaSegura({
        mesa_codigo,
        cliente_nombre,
        cliente_telefono,
        fecha,
        hora_llegada,
        duracion_horas,
        personas,
        notas: "Registrada desde Recepción / Panel Admin"
      });

      if (!resp || !resp.ok) {
        mostrarToast(resp?.mensaje || "No se pudo bloquear la mesa en ese horario.", "error");
        return;
      }

      // Al ser creada por el admin, la confirmamos de inmediato
      await window.CaballeroDB.actualizarEstadoReserva(resp.reserva.id, "confirmada");
      modalManual?.classList.remove("open");
      await recargarReservasYMesaMapa(false);
      mostrarToast(`Mesa ${mesa_codigo} bloqueada en rojo exitosamente.`, "success");
    });

    // Guardar Configuración General del Local
    document.getElementById("form-config-local")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const nuevosDatos = {
          whatsapp: document.getElementById("cfg-whatsapp")?.value.replace(/\D/g, ""),
          instagram: document.getElementById("cfg-instagram")?.value.trim(),
          tarifa_pool_usd: Number(document.getElementById("cfg-tarifa-pool")?.value || 6.99),
          tarifa_pool_referencia_usd: Number(document.getElementById("cfg-tarifa-ref")?.value || 7.00),
          duracion_comida_horas: Number(document.getElementById("cfg-duracion-comida")?.value || 2),
          ubicacion: document.getElementById("cfg-ubicacion")?.value.trim(),
          slogan: document.getElementById("cfg-slogan")?.value.trim(),
          horario_texto: document.getElementById("cfg-horario")?.value.trim(),
          aviso_lunes_texto: document.getElementById("cfg-aviso-lunes")?.value.trim(),
          aviso_iva_texto: document.getElementById("cfg-aviso-iva")?.value.trim()
        };

        AdminState.config = await window.CaballeroDB.guardarConfiguracion(nuevosDatos);
        renderKPIsYReservas();
        mostrarToast("Configuración guardada y sincronizada en tiempo real.", "success");
      } catch (err) {
        mostrarToast("Error al guardar configuración: " + err.message, "error");
      }
    });
  }

  // ==========================================================================
  // 7. NOTIFICACIONES DEL NAVEGADOR, ALERTA SONORA (WEB AUDIO API) Y TOASTS
  // ==========================================================================
  function actualizarBotonNotificacionesUI() {
    const btn = document.getElementById("btn-toggle-browser-notif");
    if (!btn) return;
    if (!AdminState.notificacionesNavegadorActivas) {
      btn.textContent = "🔕 Notificaciones: OFF";
      btn.className = "btn-sm reject";
      return;
    }
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      btn.textContent = "🔔 Notificaciones: Activas";
      btn.className = "btn-sm accept";
    } else {
      btn.textContent = "🔔 Notificaciones: Activas";
      btn.className = "btn-sm accept";
    }
  }

  async function solicitarPermisoNotificacionesNavegador(mostrarConfirmacion = false) {
    if (typeof Notification === "undefined") return;
    try {
      if (Notification.permission === "default") {
        const perm = await Notification.requestPermission();
        AdminState.notificacionesNavegadorActivas = perm !== "denied";
      }
      actualizarBotonNotificacionesUI();
      if (mostrarConfirmacion) {
        mostrarToast(
          Notification.permission === "granted"
            ? "Notificaciones del navegador activadas para Reservas y Delivery."
            : "Alertas visuales y sonoras en vivo activas para Reservas y Delivery.",
          "success"
        );
      }
    } catch (_) {}
  }

  function dispararNotificacionNavegador(titulo, cuerpo) {
    if (!AdminState.notificacionesNavegadorActivas) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      const n = new Notification(titulo, {
        body: cuerpo,
        tag: "caballero-pool-notif-" + Date.now()
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch (_) {}
  }

  function reproducirSonidoNuevaReserva() {
    if (!AdminState.sonidoActivo) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      // Acorde suave en dos tonos dorados (La5 -> Mi6)
      [880, 1318.5].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.14, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.46);
      });
    } catch (_) {}
  }

  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function mostrarToast(mensaje, tipo = "info") {
    const container = document.getElementById("toast-container");
    if (!container) return;

    const toast = document.createElement("div");
    toast.className = `toast-msg ${tipo}`;
    const icono = tipo === "error" ? "⚠️" : tipo === "success" ? "✅" : "🔔";
    toast.innerHTML = `<span>${icono}</span><span>${escapeHTML(mensaje)}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transition = "opacity 0.25s ease";
      setTimeout(() => toast.remove(), 260);
    }, 4500);
  }

  function escapeHTML(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
})();
