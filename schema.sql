-- =============================================================================
-- EL CABALLERO DEL POOL (Gentleman Pool Bar) · @gentlmanpool.pzo
-- Alta Vista, Puerto Ordaz, Venezuela
-- Script SQL Completo para Supabase (PostgreSQL + Realtime + Storage + RLS + RPC)
-- =============================================================================

-- Extensiones necesarias
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================================================
-- 0. CUENTAS DE ADMINISTRACIÓN EN SUPABASE AUTH (DUEÑO Y ADMINISTRACIÓN)
-- Correos que debes crear en Supabase (Authentication -> Users -> Add user):
--   1) Dueño:          dueno@caballerodelpool.com
--   2) Administración: administracion@caballerodelpool.com
-- =============================================================================
CREATE OR REPLACE FUNCTION public.usuario_admin_actual()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email  TEXT := LOWER(BTRIM(COALESCE(auth.jwt() ->> 'email', '')));
    v_nombre TEXT;
BEGIN
    v_nombre := CASE v_email
        WHEN 'dueno@caballerodelpool.com'          THEN 'Dueño'
        WHEN 'administracion@caballerodelpool.com' THEN 'Administración'
        ELSE NULL
    END;
    IF v_nombre IS NULL AND v_email = '' AND CURRENT_USER IN ('postgres', 'supabase_admin', 'service_role') THEN
        RETURN 'Dueño';
    END IF;
    RETURN v_nombre;
END;
$$;

GRANT EXECUTE ON FUNCTION public.usuario_admin_actual() TO anon, authenticated;

-- =============================================================================
-- 1. TABLA: configuracion_local
-- Configuración general del local editable en tiempo real desde admin.html
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.configuracion_local (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    nombre_local TEXT NOT NULL DEFAULT 'El Caballero del Pool',
    slogan TEXT NOT NULL DEFAULT 'Bienvenido a El Caballero del Pool — Pool, Comida & Coctelería',
    instagram TEXT NOT NULL DEFAULT '@gentlmanpool.pzo',
    ubicacion TEXT NOT NULL DEFAULT 'Alta Vista, Puerto Ordaz, Venezuela',
    whatsapp TEXT NOT NULL DEFAULT '584248901496',
    tarifa_pool_usd NUMERIC(10, 2) NOT NULL DEFAULT 6.99,
    tarifa_pool_referencia_usd NUMERIC(10, 2) NOT NULL DEFAULT 7.00,
    duracion_comida_horas INT NOT NULL DEFAULT 2,
    hora_apertura_24 INT NOT NULL DEFAULT 15, -- 15:00 = 3:00 PM
    hora_cierre_24 INT NOT NULL DEFAULT 23,   -- 23:00 = 11:00 PM (último turno de llegada)
    horario_texto TEXT NOT NULL DEFAULT 'Martes a Domingo a partir de las 3:00 PM',
    aviso_lunes_texto TEXT NOT NULL DEFAULT '¡A partir del 1 de diciembre también abrimos los Lunes! (Todos los días desde las 3:00 PM)',
    aviso_iva_texto TEXT NOT NULL DEFAULT 'Todos los precios incluyen IVA y no cobramos el 10% de servicio',
    fecha_apertura_lunes DATE NOT NULL DEFAULT '2026-12-01',
    pin_admin TEXT NOT NULL DEFAULT 'Caballero2026',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =============================================================================
-- 2. TABLA: productos_menu
-- Catálogo digital SIN control de inventario ni stock. Solo disponibilidad simple
-- y flag estricto permite_delivery (Comida y Bebidas selladas = true, Bar = false)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.productos_menu (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL,
    categoria TEXT NOT NULL CHECK (categoria IN (
        'hamburguesas',
        'extras',
        'platos_fuertes',
        'perros_calientes',
        'entradas_combos',
        'bebidas_selladas',
        'bebidas_preparadas',
        'cocteles',
        'cervezas_licores'
    )),
    grupo_principal TEXT NOT NULL DEFAULT 'comida' CHECK (grupo_principal IN (
        'comida',
        'bebidas_selladas',
        'bar_cocteleria'
    )),
    descripcion TEXT NOT NULL DEFAULT '',
    precio_usd NUMERIC(10, 2) NOT NULL CHECK (precio_usd >= 0),
    imagen_url TEXT DEFAULT '',
    disponible BOOLEAN NOT NULL DEFAULT TRUE,
    permite_delivery BOOLEAN NOT NULL DEFAULT TRUE,
    destacado BOOLEAN NOT NULL DEFAULT FALSE,
    orden INT NOT NULL DEFAULT 100,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Regla automática de negocio: todo ítem del grupo 'bar_cocteleria' o categorías
-- de bar/coctelería jamás permite delivery salvo comida y bebidas selladas.
CREATE OR REPLACE FUNCTION public.enforce_delivery_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.categoria IN ('bebidas_preparadas', 'cocteles', 'cervezas_licores') THEN
        NEW.grupo_principal := 'bar_cocteleria';
    ELSIF NEW.categoria = 'bebidas_selladas' THEN
        NEW.grupo_principal := 'bebidas_selladas';
    ELSE
        NEW.grupo_principal := 'comida';
    END IF;
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_delivery_rules ON public.productos_menu;
CREATE TRIGGER trg_enforce_delivery_rules
BEFORE INSERT OR UPDATE ON public.productos_menu
FOR EACH ROW EXECUTE FUNCTION public.enforce_delivery_rules();

-- =============================================================================
-- 3. TABLA: mesas
-- Mesas físicas del local para el plano interactivo SVG (Comida M1..M8, Pool P1..P6)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.mesas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    codigo TEXT NOT NULL UNIQUE, -- Ej: 'M1', 'M2', 'P1', 'P2'
    nombre TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('comida', 'pool')),
    capacidad INT NOT NULL DEFAULT 4,
    forma TEXT NOT NULL DEFAULT 'redonda' CHECK (forma IN ('redonda', 'rectangular', 'vip', 'pool')),
    ubicacion_zona TEXT NOT NULL DEFAULT 'Salón Principal',
    pos_x INT NOT NULL DEFAULT 0,
    pos_y INT NOT NULL DEFAULT 0,
    activa BOOLEAN NOT NULL DEFAULT TRUE,
    orden INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =============================================================================
-- 4. TABLA: reservas
-- Reservas en tiempo real con hora exacta de llegada y bloqueo automático
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.reservas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mesa_id UUID NOT NULL REFERENCES public.mesas(id) ON DELETE CASCADE,
    mesa_codigo TEXT NOT NULL,
    tipo_mesa TEXT NOT NULL CHECK (tipo_mesa IN ('comida', 'pool')),
    cliente_nombre TEXT NOT NULL,
    cliente_telefono TEXT NOT NULL,
    personas INT NOT NULL DEFAULT 2,
    fecha DATE NOT NULL,
    hora_llegada TIME NOT NULL,
    duracion_horas INT NOT NULL DEFAULT 2 CHECK (duracion_horas >= 1 AND duracion_horas <= 12),
    inicio_ts TIMESTAMPTZ NOT NULL,
    fin_ts TIMESTAMPTZ NOT NULL,
    monto_estimado_usd NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN (
        'pendiente',
        'confirmada',
        'en_curso',
        'finalizada',
        'cancelada',
        'rechazada'
    )),
    notas TEXT DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_rango_reserva CHECK (fin_ts > inicio_ts)
);

CREATE INDEX IF NOT EXISTS idx_reservas_mesa_fecha ON public.reservas(mesa_id, fecha, estado);
CREATE INDEX IF NOT EXISTS idx_reservas_rango_ts ON public.reservas(inicio_ts, fin_ts, estado);

-- =============================================================================
-- 4.1 TABLA: pedidos_delivery
-- Registro en tiempo real de pedidos de Delivery y Retiro enviados por clientes
-- para notificar instantáneamente al Panel Administrador
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.pedidos_delivery (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cliente_nombre TEXT NOT NULL,
    cliente_telefono TEXT NOT NULL DEFAULT '',
    modalidad TEXT NOT NULL DEFAULT 'delivery' CHECK (modalidad IN ('delivery', 'retiro')),
    direccion TEXT NOT NULL DEFAULT '',
    notas TEXT NOT NULL DEFAULT '',
    items JSONB NOT NULL DEFAULT '[]'::JSONB,
    subtotal_usd NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN (
        'pendiente',
        'en_preparacion',
        'enviado',
        'entregado',
        'cancelado'
    )),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pedidos_delivery_estado ON public.pedidos_delivery(estado, created_at DESC);

-- =============================================================================
-- 5. FUNCIONES RPC ATÓMICAS (PREVENCIÓN DE DOBLE RESERVA Y GESTIÓN EN VIVO)
-- =============================================================================

-- 5.1 Liberar automáticamente reservas cuyo tiempo tope ya expiró
CREATE OR REPLACE FUNCTION public.limpiar_reservas_vencidas()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_actualizadas INT;
BEGIN
    UPDATE public.reservas
    SET estado = 'finalizada',
        updated_at = NOW()
    WHERE estado IN ('pendiente', 'confirmada', 'en_curso')
      AND fin_ts <= NOW();

    GET DIAGNOSTICS v_actualizadas = ROW_COUNT;
    RETURN v_actualizadas;
END;
$$;

-- 5.2 RPC Transaccional: crear_reserva_segura
-- "El primero que selecciona se la queda": Bloquea la fila de la mesa con FOR UPDATE
-- para garantizar atomicidad absoluta ante solicitudes simultáneas.
CREATE OR REPLACE FUNCTION public.crear_reserva_segura(
    p_mesa_codigo TEXT,
    p_cliente_nombre TEXT,
    p_cliente_telefono TEXT,
    p_fecha DATE,
    p_hora_llegada TIME,
    p_duracion_horas INT DEFAULT NULL,
    p_personas INT DEFAULT 2,
    p_notas TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_mesa RECORD;
    v_config RECORD;
    v_duracion INT;
    v_inicio_ts TIMESTAMPTZ;
    v_fin_ts TIMESTAMPTZ;
    v_monto NUMERIC(10, 2);
    v_conflicto RECORD;
    v_nueva_reserva public.reservas;
    v_dow INT;
BEGIN
    -- 1. Limpiar reservas vencidas antes de verificar
    PERFORM public.limpiar_reservas_vencidas();

    -- 2. Obtener configuración del local
    SELECT * INTO v_config FROM public.configuracion_local WHERE id = 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Configuración del local no encontrada';
    END IF;

    -- 3. Bloquear la mesa objetivo (FOR UPDATE serializa intentos concurrentes sobre la misma mesa)
    SELECT * INTO v_mesa
    FROM public.mesas
    WHERE codigo = p_mesa_codigo AND activa = TRUE
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'ok', FALSE,
            'codigo', 'MESA_NO_DISPONIBLE',
            'mensaje', 'La mesa seleccionada no existe o no está habilitada.'
        );
    END IF;

    -- 4. Validar día lunes antes del 1 de diciembre
    v_dow := EXTRACT(DOW FROM p_fecha); -- 1 = Lunes
    IF v_dow = 1 AND p_fecha < v_config.fecha_apertura_lunes THEN
        RETURN jsonb_build_object(
            'ok', FALSE,
            'codigo', 'LUNES_CERRADO',
            'mensaje', 'Los lunes abrimos a partir del 1 de diciembre. Selecciona Martes a Domingo o una fecha desde el 1 de diciembre.'
        );
    END IF;

    -- 5. Validar horario de apertura (desde las 3:00 PM / 15:00)
    IF EXTRACT(HOUR FROM p_hora_llegada) < v_config.hora_apertura_24 THEN
        RETURN jsonb_build_object(
            'ok', FALSE,
            'codigo', 'FUERA_DE_HORARIO',
            'mensaje', 'Nuestro horario de apertura es a partir de las 3:00 PM.'
        );
    END IF;

    -- 6. Calcular duración automática según tipo de mesa
    IF v_mesa.tipo = 'comida' THEN
        -- Mesas de Comida: siempre 2 horas fijas automáticas (configurable en admin)
        v_duracion := COALESCE(v_config.duracion_comida_horas, 2);
        v_monto := 0.00;
    ELSE
        -- Mesas de Pool: duración elegida por el cliente (mínimo 1h, máximo 8h)
        v_duracion := GREATEST(1, LEAST(COALESCE(p_duracion_horas, 1), 8));
        v_monto := ROUND(v_duracion * v_config.tarifa_pool_usd, 2);
    END IF;

    -- 7. Construir timestamps en zona horaria de Venezuela (America/Caracas, UTC-4)
    v_inicio_ts := ((p_fecha::TEXT || ' ' || p_hora_llegada::TEXT)::TIMESTAMP AT TIME ZONE 'America/Caracas');
    v_fin_ts := v_inicio_ts + (v_duracion || ' hours')::INTERVAL;

    -- 8. Verificar si existe cualquier reserva activa solapada en ese rango horario
    SELECT id, cliente_nombre, hora_llegada, fin_ts, estado
    INTO v_conflicto
    FROM public.reservas
    WHERE mesa_id = v_mesa.id
      AND estado IN ('pendiente', 'confirmada', 'en_curso')
      AND fin_ts > NOW()
      AND inicio_ts < v_fin_ts
      AND fin_ts > v_inicio_ts
    LIMIT 1;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'ok', FALSE,
            'codigo', 'MESA_OCUPADA',
            'mensaje', '¡Lo sentimos! Esta mesa acaba de ser reservada para ese horario'
        );
    END IF;

    -- 9. Insertar la nueva reserva de forma segura
    INSERT INTO public.reservas (
        mesa_id,
        mesa_codigo,
        tipo_mesa,
        cliente_nombre,
        cliente_telefono,
        personas,
        fecha,
        hora_llegada,
        duracion_horas,
        inicio_ts,
        fin_ts,
        monto_estimado_usd,
        estado,
        notas
    ) VALUES (
        v_mesa.id,
        v_mesa.codigo,
        v_mesa.tipo,
        TRIM(p_cliente_nombre),
        TRIM(p_cliente_telefono),
        GREATEST(1, COALESCE(p_personas, 2)),
        p_fecha,
        p_hora_llegada,
        v_duracion,
        v_inicio_ts,
        v_fin_ts,
        v_monto,
        'pendiente',
        COALESCE(p_notas, '')
    )
    RETURNING * INTO v_nueva_reserva;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'codigo', 'RESERVA_CREADA',
        'mensaje', 'Reserva registrada con éxito.',
        'reserva', to_jsonb(v_nueva_reserva)
    );
END;
$$;

-- 5.3 RPC: extender_reserva_hora (+1h o +Xh desde el Panel Admin)
CREATE OR REPLACE FUNCTION public.extender_reserva_hora(
    p_reserva_id UUID,
    p_horas_extra INT DEFAULT 1
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_res public.reservas;
    v_config public.configuracion_local;
    v_nuevas_horas INT;
    v_nuevo_monto NUMERIC(10, 2);
BEGIN
    SELECT * INTO v_res FROM public.reservas WHERE id = p_reserva_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'mensaje', 'Reserva no encontrada.');
    END IF;

    SELECT * INTO v_config FROM public.configuracion_local WHERE id = 1;

    v_nuevas_horas := v_res.duracion_horas + GREATEST(1, COALESCE(p_horas_extra, 1));
    IF v_res.tipo_mesa = 'pool' THEN
        v_nuevo_monto := ROUND(v_nuevas_horas * COALESCE(v_config.tarifa_pool_usd, 6.99), 2);
    ELSE
        v_nuevo_monto := v_res.monto_estimado_usd;
    END IF;

    UPDATE public.reservas
    SET duracion_horas = v_nuevas_horas,
        fin_ts = fin_ts + (GREATEST(1, COALESCE(p_horas_extra, 1)) || ' hours')::INTERVAL,
        monto_estimado_usd = v_nuevo_monto,
        estado = CASE WHEN estado = 'pendiente' THEN 'confirmada' ELSE estado END,
        updated_at = NOW()
    WHERE id = p_reserva_id
    RETURNING * INTO v_res;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'mensaje', 'Tiempo extendido exitosamente.',
        'reserva', to_jsonb(v_res)
    );
END;
$$;

-- 5.4 RPC: liberar_mesa_ahora (Pasa la mesa a VERDE inmediatamente)
CREATE OR REPLACE FUNCTION public.liberar_mesa_ahora(
    p_reserva_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_res public.reservas;
BEGIN
    UPDATE public.reservas
    SET estado = 'finalizada',
        fin_ts = CASE
            WHEN fin_ts <= NOW() THEN fin_ts
            WHEN inicio_ts < NOW() THEN NOW()
            ELSE fin_ts
        END,
        updated_at = NOW()
    WHERE id = p_reserva_id
    RETURNING * INTO v_res;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'mensaje', 'Reserva no encontrada.');
    END IF;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'mensaje', 'Mesa liberada inmediatamente a estado disponible (verde).',
        'reserva', to_jsonb(v_res)
    );
END;
$$;

-- =============================================================================
-- 6. POLÍTICAS DE SEGURIDAD (ROW LEVEL SECURITY - RLS) Y PERMISOS DE TABLA
-- =============================================================================
ALTER TABLE public.configuracion_local ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.productos_menu ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pedidos_delivery ENABLE ROW LEVEL SECURITY;

-- Permisos explícitos de esquema y tablas para roles anon y authenticated
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.configuracion_local TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.productos_menu TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mesas TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.reservas TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pedidos_delivery TO anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;

-- Políticas de lectura y operación para cliente público y panel administrador
DROP POLICY IF EXISTS "Lectura publica configuracion" ON public.configuracion_local;
CREATE POLICY "Lectura publica configuracion" ON public.configuracion_local FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS "Actualizacion admin configuracion" ON public.configuracion_local;
CREATE POLICY "Actualizacion admin configuracion" ON public.configuracion_local FOR ALL USING (TRUE) WITH CHECK (TRUE);

DROP POLICY IF EXISTS "Lectura publica menu" ON public.productos_menu;
CREATE POLICY "Lectura publica menu" ON public.productos_menu FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS "Gestion admin menu" ON public.productos_menu;
CREATE POLICY "Gestion admin menu" ON public.productos_menu FOR ALL USING (TRUE) WITH CHECK (TRUE);

DROP POLICY IF EXISTS "Lectura publica mesas" ON public.mesas;
CREATE POLICY "Lectura publica mesas" ON public.mesas FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS "Gestion admin mesas" ON public.mesas;
CREATE POLICY "Gestion admin mesas" ON public.mesas FOR ALL USING (TRUE) WITH CHECK (TRUE);

DROP POLICY IF EXISTS "Lectura publica reservas" ON public.reservas;
CREATE POLICY "Lectura publica reservas" ON public.reservas FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS "Creacion y gestion reservas" ON public.reservas;
CREATE POLICY "Creacion y gestion reservas" ON public.reservas FOR ALL USING (TRUE) WITH CHECK (TRUE);

DROP POLICY IF EXISTS "Lectura publica pedidos_delivery" ON public.pedidos_delivery;
CREATE POLICY "Lectura publica pedidos_delivery" ON public.pedidos_delivery FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS "Creacion y gestion pedidos_delivery" ON public.pedidos_delivery;
CREATE POLICY "Creacion y gestion pedidos_delivery" ON public.pedidos_delivery FOR ALL USING (TRUE) WITH CHECK (TRUE);

-- Permisos para ejecutar funciones RPC con rol anon y authenticated
GRANT EXECUTE ON FUNCTION public.crear_reserva_segura(TEXT, TEXT, TEXT, DATE, TIME, INT, INT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extender_reserva_hora(UUID, INT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.liberar_mesa_ahora(UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.limpiar_reservas_vencidas() TO anon, authenticated;

-- =============================================================================
-- 7. SUPABASE STORAGE: Bucket para fotos del menú ('menu-fotos')
-- =============================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES ('menu-fotos', 'menu-fotos', TRUE)
ON CONFLICT (id) DO UPDATE SET public = TRUE;

DROP POLICY IF EXISTS "Acceso publico lectura fotos menu" ON storage.objects;
CREATE POLICY "Acceso publico lectura fotos menu"
ON storage.objects FOR SELECT
USING (bucket_id = 'menu-fotos');

DROP POLICY IF EXISTS "Subida y edicion fotos menu" ON storage.objects;
CREATE POLICY "Subida y edicion fotos menu"
ON storage.objects FOR INSERT
WITH CHECK (bucket_id = 'menu-fotos');

DROP POLICY IF EXISTS "Actualizacion fotos menu" ON storage.objects;
CREATE POLICY "Actualizacion fotos menu"
ON storage.objects FOR UPDATE
USING (bucket_id = 'menu-fotos');

DROP POLICY IF EXISTS "Eliminacion fotos menu" ON storage.objects;
CREATE POLICY "Eliminacion fotos menu"
ON storage.objects FOR DELETE
USING (bucket_id = 'menu-fotos');

-- =============================================================================
-- 8. SUPABASE REALTIME: Activar publicación en vivo para todas las tablas
-- =============================================================================
DO $$
BEGIN
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.reservas;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.mesas;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.productos_menu;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.configuracion_local;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.pedidos_delivery;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
END $$;

-- =============================================================================
-- 9. SEED DATA (CARGA INICIAL: CONFIGURACIÓN, MESAS Y MENÚ COMPLETO)
-- =============================================================================

-- 9.1 Configuración inicial
INSERT INTO public.configuracion_local (
    id, nombre_local, slogan, instagram, ubicacion, whatsapp,
    tarifa_pool_usd, tarifa_pool_referencia_usd, duracion_comida_horas,
    hora_apertura_24, hora_cierre_24, horario_texto,
    aviso_lunes_texto, aviso_iva_texto, fecha_apertura_lunes, pin_admin
) VALUES (
    1,
    'El Caballero del Pool',
    'Bienvenido a El Caballero del Pool — Pool, Comida & Coctelería',
    '@gentlmanpool.pzo',
    'Alta Vista, Puerto Ordaz',
    '584248901496',
    6.99,
    7.00,
    2,
    15,
    23,
    'Martes a Domingo a partir de las 3:00 PM',
    '¡A partir del 1 de diciembre también abrimos los Lunes! (Todos los días desde las 3:00 PM)',
    'Todos los precios incluyen IVA y no cobramos el 10% de servicio',
    '2026-12-01',
    'Caballero2026'
)
ON CONFLICT (id) DO UPDATE SET
    slogan = EXCLUDED.slogan,
    ubicacion = EXCLUDED.ubicacion,
    whatsapp = EXCLUDED.whatsapp,
    tarifa_pool_usd = EXCLUDED.tarifa_pool_usd,
    aviso_lunes_texto = EXCLUDED.aviso_lunes_texto,
    aviso_iva_texto = EXCLUDED.aviso_iva_texto;

-- 9.2 Mesas de Comida (M1 a M8) y Mesas de Pool (P1 a P6)
INSERT INTO public.mesas (codigo, nombre, tipo, capacidad, forma, ubicacion_zona, pos_x, pos_y, activa, orden)
VALUES
    -- Zona Lounge & Comida
    ('M1', 'Mesa Lounge M1', 'comida', 4, 'redonda', 'Terraza & Barra', 130, 130, TRUE, 1),
    ('M2', 'Mesa Lounge M2', 'comida', 4, 'redonda', 'Terraza & Barra', 350, 130, TRUE, 2),
    ('M3', 'Mesa Lounge M3', 'comida', 4, 'redonda', 'Salón Central', 570, 130, TRUE, 3),
    ('M4', 'Mesa Lounge M4', 'comida', 4, 'redonda', 'Salón Central', 790, 130, TRUE, 4),
    ('M5', 'Mesa Familiar M5', 'comida', 6, 'rectangular', 'Salón Central', 170, 320, TRUE, 5),
    ('M6', 'Mesa Familiar M6', 'comida', 6, 'rectangular', 'Salón Central', 460, 320, TRUE, 6),
    ('M7', 'Booth VIP Caballero M7', 'comida', 6, 'rectangular', 'Zona VIP Mirador Pool', 750, 320, TRUE, 7),
    ('M8', 'Mesa Imperial M8', 'comida', 8, 'rectangular', 'Zona VIP Mirador Pool', 460, 470, TRUE, 8),
    -- Zona Arena de Pool Profesional
    ('P1', 'Mesa Pool Pro P1', 'pool', 4, 'pool', 'Arena Principal', 180, 155, TRUE, 101),
    ('P2', 'Mesa Pool Pro P2', 'pool', 4, 'pool', 'Arena Principal', 460, 155, TRUE, 102),
    ('P3', 'Mesa Pool Pro P3', 'pool', 4, 'pool', 'Arena Principal', 740, 155, TRUE, 103),
    ('P4', 'Mesa Pool Golden P4', 'pool', 4, 'pool', 'Arena Torneo', 180, 375, TRUE, 104),
    ('P5', 'Mesa Pool Golden P5', 'pool', 4, 'pool', 'Arena Torneo', 460, 375, TRUE, 105),
    ('P6', 'Mesa Pool VIP P6', 'pool', 6, 'pool', 'Lounge VIP Pool', 740, 375, TRUE, 106)
ON CONFLICT (codigo) DO UPDATE SET
    nombre = EXCLUDED.nombre,
    tipo = EXCLUDED.tipo,
    capacidad = EXCLUDED.capacidad,
    forma = EXCLUDED.forma,
    ubicacion_zona = EXCLUDED.ubicacion_zona,
    pos_x = EXCLUDED.pos_x,
    pos_y = EXCLUDED.pos_y,
    orden = EXCLUDED.orden;

-- 9.3 Menú Completo de El Caballero del Pool
-- Limpiamos e insertamos el catálogo inicial si la tabla está vacía
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.productos_menu LIMIT 1) THEN
        INSERT INTO public.productos_menu
            (nombre, categoria, grupo_principal, descripcion, precio_usd, imagen_url, disponible, permite_delivery, destacado, orden)
        VALUES
            -- =================================================================
            -- 1. COMIDA (permite_delivery = TRUE)
            -- =================================================================
            -- HAMBURGUESAS
            ('Hamburguesa Callejera', 'hamburguesas', 'comida', 'Jugosa carne a la parrilla, queso fundido, tocineta crocante, papas ralladas, vegetales frescos y salsas de la casa en pan brioche dorado.', 9.00, 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, TRUE, 1),
            ('Hamburguesa Chicken Lee', 'hamburguesas', 'comida', 'Filete de pollo crispy empanizado al estilo oriental, queso cheddar, tocineta, ensalada fresca y aderezo especial El Caballero.', 9.00, 'https://images.unsplash.com/photo-1606755962773-d324e0a13086?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, TRUE, 2),
            ('Hamburguesa Riky Martin', 'hamburguesas', 'comida', 'Combinación explosiva de sabor con carne premium, jamón ahumado, queso amarillo, tocineta, huevo y salsa especial.', 8.00, 'https://images.unsplash.com/photo-1553979459-d2229ba7433b?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 3),
            ('Hamburguesa Kids', 'hamburguesas', 'comida', 'Tamaño ideal para los pequeños: carne suave a la plancha, queso cheddar fundido y papas fritas crujientes.', 6.00, 'https://images.unsplash.com/photo-1572802419224-296b0aeee0d9?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 4),

            -- EXTRAS (Sección de adicionales para hamburguesas y platos)
            ('Extra de Carne', 'extras', 'comida', 'Porción adicional de carne de res a la parrilla para tu hamburguesa o plato.', 2.50, 'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 10),
            ('Extra de Pollo', 'extras', 'comida', 'Porción adicional de pollo a la plancha o crispy.', 2.50, 'https://images.unsplash.com/photo-1626645738196-c2a7c87a8f58?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 11),
            ('Extra de Tocineta', 'extras', 'comida', 'Lonjas de tocineta ahumada crocante.', 1.50, 'https://images.unsplash.com/photo-1528607929212-2636ec44253e?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 12),
            ('Extra de Queso', 'extras', 'comida', 'Doble porción de queso fundido.', 1.50, 'https://images.unsplash.com/photo-1486297678162-eb2a19b0a32d?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 13),
            ('Extra de Jamón', 'extras', 'comida', 'Lonjas de jamón seleccionado a la plancha.', 1.00, 'https://images.unsplash.com/photo-1524438418049-ab2acb7aa48f?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 14),
            ('Extra de Huevo', 'extras', 'comida', 'Huevo a la plancha en su punto.', 1.00, 'https://images.unsplash.com/photo-1525351484163-7529414344d8?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 15),
            ('Extra de Pepinillos', 'extras', 'comida', 'Rodajas de pepinillos encurtidos.', 1.00, 'https://images.unsplash.com/photo-1594212699903-ec8a3eca50f5?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 16),

            -- PLATOS FUERTES
            ('Club House', 'platos_fuertes', 'comida', 'Clásico sándwich de tres pisos con pollo, jamón, queso, tocineta, huevo, vegetales frescos y ración de papas fritas.', 10.00, 'https://images.unsplash.com/photo-1528735602780-2552fd46c7af?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, TRUE, 20),
            ('Pepito El Caballero', 'platos_fuertes', 'comida', 'Pan campesino tostado relleno de lomito/pollo a la plancha, queso gratinado, tocineta, papas y salsas de la casa.', 10.00, 'https://images.unsplash.com/photo-1619860860774-1e2e17343432?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, TRUE, 21),
            ('Parrilla El Caballero', 'platos_fuertes', 'comida', 'Cortes seleccionados de carne y pollo a las brasas, chorizo, queso a la plancha, papas fritas y guasacaca cremosa.', 10.00, 'https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, TRUE, 22),
            ('Shawarma El Caballero', 'platos_fuertes', 'comida', 'Pan árabe artesanal relleno de carne y pollo marinados en especias, vegetales frescos y salsa de ajo.', 9.00, 'https://images.unsplash.com/photo-1561651823-34feb02250e4?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 23),

            -- PERROS CALIENTES
            ('Perro Caliente Sencillo', 'perros_calientes', 'comida', 'Pan suave al vapor, salchicha premium, vegetales frescos, papas ralladas, queso y trío de salsas.', 3.00, 'https://images.unsplash.com/photo-1619740455993-9e612b1af08a?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 30),
            ('Perro Caliente El Caballero', 'perros_calientes', 'comida', 'Especial de la casa con salchicha jumbo, tocineta crocante, queso fundido, maíz, papas y salsa especial.', 5.00, 'https://images.unsplash.com/photo-1541214113241-21578d2d9b62?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, TRUE, 31),

            -- ENTRADAS Y COMBOS
            ('Tequeños', 'entradas_combos', 'comida', 'Ración de tequeños dorados rellenos de abundante queso blanco semiduro con salsa tártara de la casa.', 5.00, 'https://images.unsplash.com/photo-1541592106381-b31e9677c0e5?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, TRUE, 40),
            ('Pastelitos', 'entradas_combos', 'comida', 'Ración de pastelitos crujientes recién fritos acompañados de salsa de ajo.', 5.00, 'https://images.unsplash.com/photo-1601050690597-df0568f70950?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 41),
            ('Ración de Papas Fritas', 'entradas_combos', 'comida', 'Papas fritas corte clásico doradas al momento con toque de sal y salsas.', 4.00, 'https://images.unsplash.com/photo-1576107232684-1279f3908594?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 42),
            ('Nuggets de Pollo', 'entradas_combos', 'comida', 'Crujientes nuggets de pechuga de pollo acompañados de papas fritas y salsa BBQ / miel mostaza.', 6.00, 'https://images.unsplash.com/photo-1562967914-608f82629710?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 43),
            ('Combos Picada Mix', 'entradas_combos', 'comida', 'Combo ideal para compartir mientras juegas pool: selección de pasapalos calientes con salsas.', 5.00, 'https://images.unsplash.com/photo-1625938145744-e380515399b7?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 44),
            ('Ensalada César Tradicional', 'entradas_combos', 'comida', 'Lechuga romana fresca, crutones dorados al ajo, queso parmesano y aderezo César artesanal.', 7.00, 'https://images.unsplash.com/photo-1550304943-4f24f54ddde9?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 45),
            ('Ensalada César con Pollo', 'entradas_combos', 'comida', 'Ensalada César tradicional coronada con jugosas tiras de pechuga de pollo grillada.', 10.00, 'https://images.unsplash.com/photo-1546793665-c74683f339c1?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 46),

            -- =================================================================
            -- 2. BEBIDAS ENVASADAS / SELLADAS (permite_delivery = TRUE)
            -- Únicas bebidas autorizadas para delivery por venir selladas
            -- =================================================================
            ('Refresco de Lata', 'bebidas_selladas', 'bebidas_selladas', 'Refresco en lata 355ml bien frío (Coca-Cola, Chinotto, Frescolita, Pepsi). Envase sellado.', 1.50, 'https://images.unsplash.com/photo-1622483767028-3f66f32aef97?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 50),
            ('Agua Mineral', 'bebidas_selladas', 'bebidas_selladas', 'Botella de agua mineral natural sellada.', 1.50, 'https://images.unsplash.com/photo-1564419320461-6870880221ad?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 51),
            ('Jugo Yukery', 'bebidas_selladas', 'bebidas_selladas', 'Jugo Yukery en envase sellado (Naranja, Durazno, Manzana, Pera).', 2.00, 'https://images.unsplash.com/photo-1600271886742-f049cd451bba?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, FALSE, 52),
            ('Malta en Lata / Botella', 'bebidas_selladas', 'bebidas_selladas', 'Malta bien fría en lata o botella sellada, ideal para acompañar tus hamburguesas o tequeños.', 2.00, 'https://images.unsplash.com/photo-1581006852262-e4307cf6283a?auto=format&fit=crop&w=800&q=80', TRUE, TRUE, TRUE, 53),

            -- =================================================================
            -- 3. BAR, COCTELERÍA Y BEBIDAS PREPARADAS (permite_delivery = FALSE)
            -- SOLO CONSUMO EN LOCAL
            -- =================================================================
            -- BEBIDAS PREPARADAS SIN ALCOHOL
            ('Nestea Frío Preparado', 'bebidas_preparadas', 'bar_cocteleria', 'Vaso de Nestea de durazno o limón recién preparado con hielo y toque cítrico. Solo consumo en local.', 2.50, 'https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 60),
            ('Nescafé', 'bebidas_preparadas', 'bar_cocteleria', 'Taza o vaso de Nescafé espumoso preparado al instante. Solo consumo en local.', 2.20, 'https://images.unsplash.com/photo-1509042239860-f550ce710b93?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 61),
            ('Jugo Natural de Piña', 'bebidas_preparadas', 'bar_cocteleria', 'Jugo 100% fruta natural de piña batido al momento.', 3.00, 'https://images.unsplash.com/photo-1589733955941-5eeaf752f6dd?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 62),
            ('Limonada Natural', 'bebidas_preparadas', 'bar_cocteleria', 'Limonada clásica refrescante recién exprimida.', 2.50, 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 63),
            ('Limonada con Granadina', 'bebidas_preparadas', 'bar_cocteleria', 'Limonada frappé con toque dulce y vibrante de granadina.', 3.00, 'https://images.unsplash.com/photo-1556881286-fc6915169721?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 64),
            ('Limonada con Hierbabuena', 'bebidas_preparadas', 'bar_cocteleria', 'Limonada frappé infusionada con hojas frescas de hierbabuena.', 3.00, 'https://images.unsplash.com/photo-1621263764928-df1444c5e859?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 65),
            ('Jugo Natural de Parchita', 'bebidas_preparadas', 'bar_cocteleria', 'Jugo natural de parchita tropical bien frío.', 3.00, 'https://images.unsplash.com/photo-1546173159-315724a31696?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 66),
            ('Parchita con Hierbabuena', 'bebidas_preparadas', 'bar_cocteleria', 'Mezcla refrescante de parchita natural batida con hojas de hierbabuena.', 3.50, 'https://images.unsplash.com/photo-1560512823-829485b8bf24?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 67),

            -- CÓCTELES DE LA CASA Y CLÁSICOS (permite_delivery = FALSE)
            ('Golden Break (Cóctel Insignia)', 'cocteles', 'bar_cocteleria', 'Cóctel autor de El Caballero del Pool: destellos dorados, notas cítricas tropicales y licor premium.', 6.00, 'https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, TRUE, 70),
            ('Shirley Pool', 'cocteles', 'bar_cocteleria', 'Nuestra versión especial para la mesa de billar: refrescante, vibrante y equilibrado.', 5.00, 'https://images.unsplash.com/photo-1536935338788-846bb9981813?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, TRUE, 71),
            ('Mojito Clásico', 'cocteles', 'bar_cocteleria', 'Ron blanco, hierbabuena fresca macerada, zumo de limón, azúcar y soda.', 5.00, 'https://images.unsplash.com/photo-1551538827-9c037cb4f32a?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, TRUE, 72),
            ('Mojito de Parchita', 'cocteles', 'bar_cocteleria', 'Mojito cubano con reducción natural de parchita y hierbabuena fresca.', 5.50, 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 73),
            ('Mojito Eléctrico', 'cocteles', 'bar_cocteleria', 'Mojito intenso con curaçao azul y toque cítrico electrizante.', 5.50, 'https://images.unsplash.com/photo-1560512823-829485b8bf24?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 74),
            ('Daiquiri Clásico', 'cocteles', 'bar_cocteleria', 'Ron blanco frappé con zumo de limón recién exprimido y toque dulce.', 5.00, 'https://images.unsplash.com/photo-1575023782549-62ca0d244b39?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 75),
            ('Daiquiri de Parchita', 'cocteles', 'bar_cocteleria', 'Daiquiri frozen con pulpa natural de parchita.', 5.50, 'https://images.unsplash.com/photo-1546171753-97d7676e4602?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 76),
            ('Daiquiri Eléctrico', 'cocteles', 'bar_cocteleria', 'Daiquiri frozen azul con mezcla de licores cítricos.', 5.50, 'https://images.unsplash.com/photo-1560512823-829485b8bf24?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 77),
            ('Margarita Clásica', 'cocteles', 'bar_cocteleria', 'Tequila, triple sec y zumo de lima con borde escarchado de sal.', 5.50, 'https://images.unsplash.com/photo-1556855810-ac404aa91e85?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 78),
            ('Margarita de Parchita', 'cocteles', 'bar_cocteleria', 'Tequila, triple sec y parchita fresca con borde escarchado.', 6.00, 'https://images.unsplash.com/photo-1544145945-f90425340c7e?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 79),
            ('Piña Colada', 'cocteles', 'bar_cocteleria', 'Ron, crema de coco y jugo de piña natural servida bien cremosa.', 6.00, 'https://images.unsplash.com/photo-1587223962930-cb7f31384c19?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, TRUE, 80),
            ('Tinto de Verano', 'cocteles', 'bar_cocteleria', 'Vino tinto refrescado con cítricos y rodajas de naranja y limón.', 5.00, 'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 81),
            ('Cuba Libre', 'cocteles', 'bar_cocteleria', 'Ron añejo venezolano, refresco de cola, limón y hielo.', 4.50, 'https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 82),
            ('Tequila Sunrise', 'cocteles', 'bar_cocteleria', 'Tequila, jugo de naranja y degradado de granadina.', 5.50, 'https://images.unsplash.com/photo-1536935338788-846bb9981813?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 83),
            ('Sex on the Beach', 'cocteles', 'bar_cocteleria', 'Vodka, licor de durazno, jugo de naranja y arándanos.', 5.50, 'https://images.unsplash.com/photo-1560512823-829485b8bf24?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 84),
            ('Vodka Tonic', 'cocteles', 'bar_cocteleria', 'Vodka premium servido con agua tónica fría y twist de limón.', 5.00, 'https://images.unsplash.com/photo-1551538827-9c037cb4f32a?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 85),
            ('Long Island Ice Tea', 'cocteles', 'bar_cocteleria', 'Potente mezcla clásica de vodka, ron, ginebra, tequila, triple sec, limón y cola.', 7.00, 'https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 86),
            ('Moscow Mule', 'cocteles', 'bar_cocteleria', 'Vodka, cerveza de jengibre, zumo de lima fresca y hierbabuena.', 6.00, 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 87),
            ('El Diablo', 'cocteles', 'bar_cocteleria', 'Tequila, licor de cassis, lima fresca y ginger beer.', 6.00, 'https://images.unsplash.com/photo-1536935338788-846bb9981813?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 88),

            -- CERVEZAS, TOBOS, TRAGOS, VINOS Y SERVICIOS (permite_delivery = FALSE)
            ('Cerveza Nacional Fría (Unidad)', 'cervezas_licores', 'bar_cocteleria', 'Polar Pilsen, Polar Light o Solera servida bien fría en el local.', 1.50, 'https://images.unsplash.com/photo-1608270586620-248524c67de9?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 90),
            ('Tobo de Cervezas (10 Unidades)', 'cervezas_licores', 'bar_cocteleria', 'Tobo con hielo y 10 cervezas bien frías para tu mesa de pool.', 14.00, 'https://images.unsplash.com/photo-1575037614876-c38a4d44f5b8?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, TRUE, 91),
            ('Trago de Ron Añejo / Whisky', 'cervezas_licores', 'bar_cocteleria', 'Trago servido en vaso corto o largo con hielo y mezclador a elección.', 4.50, 'https://images.unsplash.com/photo-1527281400683-1aae777175f8?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 92),
            ('Copa de Vino (Tinto / Blanco)', 'cervezas_licores', 'bar_cocteleria', 'Copa de vino seleccionado de la cava del Caballero.', 4.50, 'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 93),
            ('Servicio de Ron Venezolano en Mesa', 'cervezas_licores', 'bar_cocteleria', 'Botella de ron añejo con hielo, limones y mezcladores para el grupo.', 30.00, 'https://images.unsplash.com/photo-1569529465841-dfecdab7503b?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 94),
            ('Servicio de Whisky 12 Años en Mesa', 'cervezas_licores', 'bar_cocteleria', 'Botella de whisky 12 años con servicio completo de hielo y aguakina/soda.', 55.00, 'https://images.unsplash.com/photo-1527281400683-1aae777175f8?auto=format&fit=crop&w=800&q=80', TRUE, FALSE, FALSE, 95);
    END IF;
END $$;

-- =============================================================================
-- 10. CIERRES DIARIOS Y MENSUALES AUTOMÁTICOS (12:00 AM CARACAS) + ARCHIVO
-- Todos los pedidos (Delivery/Retiro) y Reservas se guardan en Supabase y se
-- consolidan cada día a las 12:00 AM y cada fin de mes, renovando el día en 0.
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.cierres_diarios (
    fecha DATE PRIMARY KEY,
    tipo TEXT NOT NULL DEFAULT 'manual' CHECK (tipo IN ('manual', 'automatico')),
    total_reservas INT NOT NULL DEFAULT 0,
    total_reservas_pool INT NOT NULL DEFAULT 0,
    total_reservas_comida INT NOT NULL DEFAULT 0,
    ingresos_pool_usd NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    total_pedidos_delivery INT NOT NULL DEFAULT 0,
    ingresos_delivery_usd NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    total_general_usd NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    detalle_reservas JSONB NOT NULL DEFAULT '[]'::JSONB,
    detalle_pedidos JSONB NOT NULL DEFAULT '[]'::JSONB,
    cerrado_por TEXT NOT NULL DEFAULT 'Sistema',
    cerrado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.cierres_mensuales (
    periodo TEXT PRIMARY KEY CHECK (periodo ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    tipo TEXT NOT NULL DEFAULT 'manual' CHECK (tipo IN ('manual', 'automatico')),
    dias_cerrados INT NOT NULL DEFAULT 0,
    total_reservas INT NOT NULL DEFAULT 0,
    ingresos_pool_usd NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    total_pedidos_delivery INT NOT NULL DEFAULT 0,
    ingresos_delivery_usd NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    total_general_usd NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    resumen_dias JSONB NOT NULL DEFAULT '[]'::JSONB,
    cerrado_por TEXT NOT NULL DEFAULT 'Sistema',
    cerrado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.cierres_diarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cierres_mensuales ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.cierres_diarios TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.cierres_mensuales TO anon, authenticated;

DROP POLICY IF EXISTS "Gestion cierres diarios" ON public.cierres_diarios;
CREATE POLICY "Gestion cierres diarios" ON public.cierres_diarios FOR ALL USING (TRUE) WITH CHECK (TRUE);

DROP POLICY IF EXISTS "Gestion cierres mensuales" ON public.cierres_mensuales;
CREATE POLICY "Gestion cierres mensuales" ON public.cierres_mensuales FOR ALL USING (TRUE) WITH CHECK (TRUE);

DO $$
BEGIN
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.cierres_diarios;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.cierres_mensuales;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
END $$;

-- 10.1 RPC: Ejecutar Cierre Diario para una fecha específica
CREATE OR REPLACE FUNCTION public.ejecutar_cierre_diario(
    p_fecha DATE,
    p_tipo TEXT DEFAULT 'manual',
    p_por TEXT DEFAULT 'Sistema'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_res_total INT := 0;
    v_res_pool INT := 0;
    v_res_comida INT := 0;
    v_ing_pool NUMERIC(12, 2) := 0.00;
    v_ped_total INT := 0;
    v_ing_ped NUMERIC(12, 2) := 0.00;
    v_det_res JSONB := '[]'::JSONB;
    v_det_ped JSONB := '[]'::JSONB;
    v_row public.cierres_diarios;
BEGIN
    SELECT
        COUNT(*) FILTER (WHERE estado NOT IN ('cancelada', 'rechazada')),
        COUNT(*) FILTER (WHERE tipo_mesa = 'pool' AND estado NOT IN ('cancelada', 'rechazada')),
        COUNT(*) FILTER (WHERE tipo_mesa = 'comida' AND estado NOT IN ('cancelada', 'rechazada')),
        COALESCE(SUM(monto_estimado_usd) FILTER (WHERE tipo_mesa = 'pool' AND estado NOT IN ('cancelada', 'rechazada')), 0),
        COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.inicio_ts), '[]'::JSONB)
    INTO v_res_total, v_res_pool, v_res_comida, v_ing_pool, v_det_res
    FROM public.reservas r
    WHERE r.fecha = p_fecha;

    SELECT
        COUNT(*) FILTER (WHERE estado <> 'cancelado'),
        COALESCE(SUM(subtotal_usd) FILTER (WHERE estado <> 'cancelado'), 0),
        COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at), '[]'::JSONB)
    INTO v_ped_total, v_ing_ped, v_det_ped
    FROM public.pedidos_delivery p
    WHERE (p.created_at AT TIME ZONE 'America/Caracas')::DATE = p_fecha;

    INSERT INTO public.cierres_diarios (
        fecha, tipo, total_reservas, total_reservas_pool, total_reservas_comida,
        ingresos_pool_usd, total_pedidos_delivery, ingresos_delivery_usd,
        total_general_usd, detalle_reservas, detalle_pedidos, cerrado_por, cerrado_en
    ) VALUES (
        p_fecha, p_tipo, v_res_total, v_res_pool, v_res_comida,
        v_ing_pool, v_ped_total, v_ing_ped,
        v_ing_pool + v_ing_ped, v_det_res, v_det_ped, COALESCE(p_por, 'Sistema'), NOW()
    )
    ON CONFLICT (fecha) DO UPDATE SET
        tipo = EXCLUDED.tipo,
        total_reservas = EXCLUDED.total_reservas,
        total_reservas_pool = EXCLUDED.total_reservas_pool,
        total_reservas_comida = EXCLUDED.total_reservas_comida,
        ingresos_pool_usd = EXCLUDED.ingresos_pool_usd,
        total_pedidos_delivery = EXCLUDED.total_pedidos_delivery,
        ingresos_delivery_usd = EXCLUDED.ingresos_delivery_usd,
        total_general_usd = EXCLUDED.total_general_usd,
        detalle_reservas = EXCLUDED.detalle_reservas,
        detalle_pedidos = EXCLUDED.detalle_pedidos,
        cerrado_por = EXCLUDED.cerrado_por,
        cerrado_en = NOW()
    RETURNING * INTO v_row;

    RETURN jsonb_build_object('ok', TRUE, 'cierre', to_jsonb(v_row));
END;
$$;

-- 10.2 RPC: Ejecutar Cierre Mensual para un período YYYY-MM
CREATE OR REPLACE FUNCTION public.ejecutar_cierre_mensual(
    p_periodo TEXT,
    p_tipo TEXT DEFAULT 'manual',
    p_por TEXT DEFAULT 'Sistema'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_dias INT := 0;
    v_res INT := 0;
    v_ing_pool NUMERIC(12, 2) := 0.00;
    v_ped INT := 0;
    v_ing_ped NUMERIC(12, 2) := 0.00;
    v_resumen JSONB := '[]'::JSONB;
    v_row public.cierres_mensuales;
BEGIN
    SELECT
        COUNT(*),
        COALESCE(SUM(total_reservas), 0),
        COALESCE(SUM(ingresos_pool_usd), 0),
        COALESCE(SUM(total_pedidos_delivery), 0),
        COALESCE(SUM(ingresos_delivery_usd), 0),
        COALESCE(jsonb_agg(jsonb_build_object(
            'fecha', fecha,
            'total_reservas', total_reservas,
            'ingresos_pool_usd', ingresos_pool_usd,
            'total_pedidos_delivery', total_pedidos_delivery,
            'ingresos_delivery_usd', ingresos_delivery_usd,
            'total_general_usd', total_general_usd
        ) ORDER BY fecha), '[]'::JSONB)
    INTO v_dias, v_res, v_ing_pool, v_ped, v_ing_ped, v_resumen
    FROM public.cierres_diarios
    WHERE to_char(fecha, 'YYYY-MM') = p_periodo;

    INSERT INTO public.cierres_mensuales (
        periodo, tipo, dias_cerrados, total_reservas, ingresos_pool_usd,
        total_pedidos_delivery, ingresos_delivery_usd, total_general_usd,
        resumen_dias, cerrado_por, cerrado_en
    ) VALUES (
        p_periodo, p_tipo, v_dias, v_res, v_ing_pool,
        v_ped, v_ing_ped, v_ing_pool + v_ing_ped,
        v_resumen, COALESCE(p_por, 'Sistema'), NOW()
    )
    ON CONFLICT (periodo) DO UPDATE SET
        tipo = EXCLUDED.tipo,
        dias_cerrados = EXCLUDED.dias_cerrados,
        total_reservas = EXCLUDED.total_reservas,
        ingresos_pool_usd = EXCLUDED.ingresos_pool_usd,
        total_pedidos_delivery = EXCLUDED.total_pedidos_delivery,
        ingresos_delivery_usd = EXCLUDED.ingresos_delivery_usd,
        total_general_usd = EXCLUDED.total_general_usd,
        resumen_dias = EXCLUDED.resumen_dias,
        cerrado_por = EXCLUDED.cerrado_por,
        cerrado_en = NOW()
    RETURNING * INTO v_row;

    RETURN jsonb_build_object('ok', TRUE, 'cierre', to_jsonb(v_row));
END;
$$;

-- 10.3 Cierre Automático Diario a las 12:00 AM (Hora Venezuela) y Mensual el día 1
CREATE OR REPLACE FUNCTION public.cierre_diario_automatico()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_ayer DATE := ((NOW() AT TIME ZONE 'America/Caracas')::DATE - INTERVAL '1 day')::DATE;
    v_hoy  DATE := (NOW() AT TIME ZONE 'America/Caracas')::DATE;
    v_res_dia JSONB;
    v_res_mes JSONB := NULL;
BEGIN
    v_res_dia := public.ejecutar_cierre_diario(v_ayer, 'automatico', 'Sistema (12:00 AM)');
    IF EXTRACT(DAY FROM v_hoy) = 1 THEN
        v_res_mes := public.ejecutar_cierre_mensual(to_char(v_ayer, 'YYYY-MM'), 'automatico', 'Sistema (Fin de Mes)');
    END IF;
    RETURN jsonb_build_object('dia', v_res_dia, 'mes', v_res_mes);
END;
$$;

GRANT EXECUTE ON FUNCTION public.ejecutar_cierre_diario(DATE, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ejecutar_cierre_mensual(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cierre_diario_automatico() TO anon, authenticated;

-- Programar ejecución automática diaria a las 12:00 AM Caracas (04:00 UTC) si pg_cron está activo
DO $cron$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        BEGIN
            CREATE EXTENSION IF NOT EXISTS pg_cron;
        EXCEPTION WHEN OTHERS THEN
            RETURN;
        END;
    END IF;
    EXECUTE $sql$SELECT cron.schedule('caballero-cierre-diario-12am', '0 4 * * *', 'SELECT public.cierre_diario_automatico()')$sql$;
EXCEPTION WHEN OTHERS THEN
    NULL;
END $cron$;
