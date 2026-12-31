// ============================================================================
// WAR-BOTS — MÓDULO 3: GARAJE, ENSAMBLADOR Y BILLETERA (Prof. Ítalo Visconti)
// Target recomendado: ES2020+ (compatible con TypeScript Playground e IDE local)
// Base de datos simulada: jugadores_garaje_db
// ============================================================================

// ============================================================================
// 1. MODELOS DE DOMINIO (jugadores_garaje_db)
// ============================================================================

type TipoPieza = 'chasis' | 'arma' | 'escudo';
type OrigenPieza = 'FABRICA' | 'CHATARRERIA';
type OperacionSaldo = 'DEBITO' | 'CREDITO';
type MotivoEmbargo = 'EMBARGO' | 'DEVOLUCION' | 'VENTA_EXPRESS';

interface EntidadBase {
  _id: string;
}

interface Jugador extends EntidadBase {
  alias: string;
  email: string;
  saldo: number;
  nivel: number;
  garaje_id: string;
  rescate_utilizado: boolean;
  created_at: Date;
  updated_at: Date;
}

interface Pieza extends EntidadBase {
  jugador_id: string;
  sku: string;
  nombre_item: string;
  tipo: TipoPieza;
  fuerza_bono: number;
  defensa_bono: number;
  precio_lista: number;
  hp_actual: number;
  hp_max: number;
  imagen_url: string;
  origen: OrigenPieza;
  created_at: Date;
}

interface Robot extends EntidadBase {
  jugador_id: string;
  nombre_robot: string;
  chasis_pieza_id: string;
  armas_ids: string[]; // 0 a 2 armas
  escudo_id: string | null;
  hp_actual: number;
  hp_max: number;
  created_at: Date;
  updated_at: Date;
}

interface MovimientoSaldo extends EntidadBase {
  jugador_id: string;
  monto: number;
  operacion: OperacionSaldo;
  concepto: string;
  saldo_anterior: number;
  nuevo_saldo: number;
  referencia_operacion?: string;
  created_at: Date;
}

// ============================================================================
// 2. CONTRATOS GENÉRICOS DE RESPUESTA Y REPOSITORIO
// ============================================================================

interface ApiResponse<T> {
  ok: boolean;
  status: number;
  api: string;
  data?: T;
  error?: {
    codigo: string;
    mensaje: string;
  };
  duracion_ms: number;
}

// Error de dominio para ser interceptado por el aspecto AOP
class WarBotsError extends Error {
  constructor(
    public readonly status: number,
    public readonly codigo: string,
    mensaje: string
  ) {
    super(mensaje);
    this.name = 'WarBotsError';
  }
}

// Repositorio genérico reutilizable para las 4 colecciones de MongoDB
class RepositorioGenerico<T extends EntidadBase> {
  private readonly coleccion = new Map<string, T>();

  constructor(private readonly nombreColeccion: string) {}

  async crear(entidad: T): Promise<T> {
    this.coleccion.set(entidad._id, { ...entidad });
    return { ...entidad };
  }

  async buscarPorId(id: string): Promise<T | null> {
    const item = this.coleccion.get(id);
    return item ? { ...item } : null;
  }

  async buscarTodos(predicado?: (item: T) => boolean): Promise<T[]> {
    const todos = Array.from(this.coleccion.values());
    const filtrados = predicado ? todos.filter(predicado) : todos;
    return filtrados.map((item) => ({ ...item }));
  }

  async actualizar(id: string, cambios: Partial<T>): Promise<T> {
    const actual = this.coleccion.get(id);
    if (!actual) {
      throw new WarBotsError(404, 'NO_ENCONTRADO', `No existe ${id} en ${this.nombreColeccion}`);
    }
    const actualizado: T = { ...actual, ...cambios };
    this.coleccion.set(id, actualizado);
    return { ...actualizado };
  }

  async eliminar(id: string): Promise<boolean> {
    return this.coleccion.delete(id);
  }
}

// Utilidad genérica de filtrado por criterio (sin mutar el arreglo original)
function filtrarColeccion<T>(items: readonly T[], criterio: (item: T) => boolean): T[] {
  return items.filter(criterio);
}

// ============================================================================
// 3. PROGRAMACIÓN FUNCIONAL — SALDOS Y CÁLCULO DE ESTADÍSTICAS
// ============================================================================

const SALDO_INICIAL = 1000;
const MONTO_RESCATE_BANCARROTA = 500;
const UMBRAL_OPERATIVO_HP = 25; // KO y embargo ocurren ESTRICTAMENTE con HP < 25

// Función pura para calcular saldo (no muta estado ni toca BD)
function calcularNuevoSaldo(
  saldoActual: number,
  monto: number,
  operacion: OperacionSaldo
): { saldo_anterior: number; nuevo_saldo: number } {
  if (monto <= 0) {
    throw new WarBotsError(400, 'MONTO_INVALIDO', 'El monto de la operación debe ser mayor a 0.');
  }

  if (operacion === 'DEBITO') {
    if (monto > saldoActual) {
      throw new WarBotsError(
        409,
        'SALDO_INSUFICIENTE',
        `Fondos insuficientes: saldo actual ${saldoActual}, débito solicitado ${monto}.`
      );
    }
    return { saldo_anterior: saldoActual, nuevo_saldo: saldoActual - monto };
  }

  return { saldo_anterior: saldoActual, nuevo_saldo: saldoActual + monto };
}

// Función pura para validar condiciones de rescate por bancarrota (API 30)
function puedeRecibirRescate(jugador: Jugador, robots: readonly Robot[]): boolean {
  const tieneRobotsOperativos = robots.some((r) => r.hp_actual >= UMBRAL_OPERATIVO_HP);
  return jugador.saldo === 0 && !tieneRobotsOperativos && !jugador.rescate_utilizado;
}

// Función pura para derivar stats globales de un robot sin persistirlos
function calcularStatsRobot(
  chasis: Pieza,
  armas: readonly Pieza[],
  escudo: Pieza | null
): { fuerza_total: number; defensa_total: number; listo_combate: boolean } {
  const bonoArmas = armas.reduce((acc, arma) => acc + arma.fuerza_bono, 0);
  const bonoEscudo = escudo ? escudo.defensa_bono : 0;

  return {
    fuerza_total: chasis.fuerza_bono + bonoArmas,
    defensa_total: chasis.defensa_bono + bonoEscudo,
    listo_combate: chasis.hp_actual >= UMBRAL_OPERATIVO_HP,
  };
}

// Función pura para determinar HP base según origen
function resolverHpInicial(origen: OrigenPieza, hpProvisto?: number): number {
  if (typeof hpProvisto === 'number') return hpProvisto;
  return origen === 'CHATARRERIA' ? 50 : 100;
}

// ============================================================================
// 4. PROGRAMACIÓN ORIENTADA A ASPECTOS (AOP) — LOGS Y MANEJO DE ERRORES
// ============================================================================

async function ejecutarConAspecto<T>(
  nombreApi: string,
  statusExito: number,
  contexto: Record<string, unknown>,
  operacion: () => Promise<T>
): Promise<ApiResponse<T>> {
  const inicio = Date.now();
  console.log(`\n[AOP -> REQ] ${nombreApi} | params:`, JSON.stringify(contexto));

  try {
    const data = await operacion();
    const duracion_ms = Date.now() - inicio;
    console.log(`[AOP <- OK ${statusExito}] ${nombreApi} (${duracion_ms}ms) | respuesta:`, JSON.stringify(data));
    return { ok: true, status: statusExito, api: nombreApi, data, duracion_ms };
  } catch (err) {
    const duracion_ms = Date.now() - inicio;
    if (err instanceof WarBotsError) {
      console.warn(
        `[AOP <- ERR ${err.status}] ${nombreApi} (${duracion_ms}ms) | ${err.codigo}: ${err.message}`
      );
      return {
        ok: false,
        status: err.status,
        api: nombreApi,
        error: { codigo: err.codigo, mensaje: err.message },
        duracion_ms,
      };
    }

    const mensaje = err instanceof Error ? err.message : 'Error interno inesperado';
    console.error(`[AOP <- FATAL 500] ${nombreApi} (${duracion_ms}ms) |`, mensaje);
    return {
      ok: false,
      status: 500,
      api: nombreApi,
      error: { codigo: 'ERROR_INTERNO', mensaje },
      duracion_ms,
    };
  }
}

// ============================================================================
// 5. SERVICIO PRINCIPAL — MÓDULO 3 (APIs 21–30)
// ============================================================================

interface PiezaPayload {
  sku: string;
  nombre_item: string;
  tipo: TipoPieza;
  fuerza_bono: number;
  defensa_bono: number;
  precio_lista: number;
  imagen_url: string;
  origen?: OrigenPieza;
  hp_actual?: number;
  piezas_adjuntas?: Omit<PiezaPayload, 'piezas_adjuntas'>[];
}

class GarajeBilleteraService {
  private readonly jugadoresRepo = new RepositorioGenerico<Jugador>('jugadores');
  private readonly robotsRepo = new RepositorioGenerico<Robot>('robots');
  private readonly piezasRepo = new RepositorioGenerico<Pieza>('piezas');
  private readonly movimientosRepo = new RepositorioGenerico<MovimientoSaldo>('movimientos_saldo');
  private secuenciaId = 1;

  constructor() {
    console.log('[INIT] Módulo 3 (jugadores_garaje_db) inicializado y listo para recibir peticiones API 21–30.');
  }

  private generarId(prefijo: string): string {
    return `${prefijo}_${String(this.secuenciaId++).padStart(3, '0')}`;
  }

  private async obtenerJugadorORechazar(id: string): Promise<Jugador> {
    const jugador = await this.jugadoresRepo.buscarPorId(id);
    if (!jugador) {
      throw new WarBotsError(404, 'JUGADOR_NO_ENCONTRADO', `Jugador ${id} no existe.`);
    }
    return jugador;
  }

  // API 21: POST /api/v1/jugadores/registro
  registrarJugador(body: { alias: string; email: string }) {
    return ejecutarConAspecto('API 21 POST /api/v1/jugadores/registro', 201, body, async () => {
      const existentes = await this.jugadoresRepo.buscarTodos((j) => j.email === body.email);
      if (existentes.length > 0) {
        throw new WarBotsError(409, 'EMAIL_DUPLICADO', `El email ${body.email} ya está registrado.`);
      }

      const now = new Date();
      const jugador_id = this.generarId('jug');
      const garaje_id = this.generarId('gar');

      const nuevoJugador: Jugador = {
        _id: jugador_id,
        alias: body.alias,
        email: body.email,
        saldo: SALDO_INICIAL,
        nivel: 1,
        garaje_id,
        rescate_utilizado: false,
        created_at: now,
        updated_at: now,
      };

      await this.jugadoresRepo.crear(nuevoJugador);

      return {
        jugador_id,
        saldo_inicial: SALDO_INICIAL,
        garaje_id,
      };
    });
  }

  // API 22: GET /api/v1/jugadores/:id/perfil
  consultarPerfil(id: string) {
    return ejecutarConAspecto(`API 22 GET /api/v1/jugadores/${id}/perfil`, 200, { id }, async () => {
      const jugador = await this.obtenerJugadorORechazar(id);
      return {
        jugador_id: jugador._id,
        alias: jugador.alias,
        saldo: jugador.saldo,
        nivel: jugador.nivel,
      };
    });
  }

  // API 23: PUT /api/v1/jugadores/:id/saldo
  actualizarSaldo(
    id: string,
    body: { monto: number; operacion: OperacionSaldo; concepto: string; referencia_operacion?: string }
  ) {
    return ejecutarConAspecto(`API 23 PUT /api/v1/jugadores/${id}/saldo`, 200, { id, ...body }, async () => {
      // Idempotencia básica por referencia_operacion
      if (body.referencia_operacion) {
        const previos = await this.movimientosRepo.buscarTodos(
          (m) => m.jugador_id === id && m.referencia_operacion === body.referencia_operacion
        );
        if (previos.length > 0) {
          const prev = previos[0];
          return {
            jugador_id: id,
            saldo_anterior: prev.saldo_anterior,
            nuevo_saldo: prev.nuevo_saldo,
          };
        }
      }

      const jugador = await this.obtenerJugadorORechazar(id);
      const { saldo_anterior, nuevo_saldo } = calcularNuevoSaldo(jugador.saldo, body.monto, body.operacion);

      const movimiento: MovimientoSaldo = {
        _id: this.generarId('mov'),
        jugador_id: id,
        monto: body.monto,
        operacion: body.operacion,
        concepto: body.concepto,
        saldo_anterior,
        nuevo_saldo,
        referencia_operacion: body.referencia_operacion,
        created_at: new Date(),
      };

      // Persistencia concurrente de saldo + movimiento
      const resultados = await Promise.allSettled([
        this.jugadoresRepo.actualizar(id, { saldo: nuevo_saldo, updated_at: new Date() }),
        this.movimientosRepo.crear(movimiento),
      ]);

      const fallo = resultados.find((r) => r.status === 'rejected');
      if (fallo) {
        throw new WarBotsError(500, 'ERROR_TRANSACCION_SALDO', 'No se pudo completar la actualización de saldo.');
      }

      return { jugador_id: id, saldo_anterior, nuevo_saldo };
    });
  }

  // API 24: GET /api/v1/jugadores/:id/inventario
  consultarInventario(id: string) {
    return ejecutarConAspecto(`API 24 GET /api/v1/jugadores/${id}/inventario`, 200, { id }, async () => {
      // Consultas concurrentes con Promise.allSettled()
      const [jugadorRes, robotsRes, piezasRes] = await Promise.allSettled([
        this.obtenerJugadorORechazar(id),
        this.robotsRepo.buscarTodos((r) => r.jugador_id === id),
        this.piezasRepo.buscarTodos((p) => p.jugador_id === id),
      ]);

      if (jugadorRes.status === 'rejected') throw jugadorRes.reason;
      const robots = robotsRes.status === 'fulfilled' ? robotsRes.value : [];
      const piezas = piezasRes.status === 'fulfilled' ? piezasRes.value : [];

      const piezasMap = new Map(piezas.map((p) => [p._id, p]));
      const idsEquipadas = new Set<string>();

      const robotsVista = robots.map((r) => {
        idsEquipadas.add(r.chasis_pieza_id);
        r.armas_ids.forEach((aId) => idsEquipadas.add(aId));
        if (r.escudo_id) idsEquipadas.add(r.escudo_id);

        const chasis = piezasMap.get(r.chasis_pieza_id)!;
        const armas = r.armas_ids.map((aId) => piezasMap.get(aId)).filter((p): p is Pieza => Boolean(p));
        const escudo = r.escudo_id ? piezasMap.get(r.escudo_id) ?? null : null;
        const stats = calcularStatsRobot(chasis, armas, escudo);

        return {
          robot_id: r._id,
          nombre_robot: r.nombre_robot,
          chasis_pieza_id: r.chasis_pieza_id,
          armas_ids: r.armas_ids,
          escudo_id: r.escudo_id,
          hp_actual: r.hp_actual,
          hp_max: r.hp_max,
          fuerza_total: stats.fuerza_total,
          defensa_total: stats.defensa_total,
        };
      });

      const piezas_sueltas = filtrarColeccion(piezas, (p) => !idsEquipadas.has(p._id)).map((p) => ({
        pieza_instancia_id: p._id,
        sku: p.sku,
        nombre_item: p.nombre_item,
        tipo: p.tipo,
        fuerza_bono: p.fuerza_bono,
        defensa_bono: p.defensa_bono,
        precio_lista: p.precio_lista,
        hp_actual: p.hp_actual,
        hp_max: p.hp_max,
        origen: p.origen,
        imagen_url: p.imagen_url,
      }));

      return { robots: robotsVista, piezas_sueltas };
    });
  }

  // API 25: POST /api/v1/jugadores/:id/inventario
  ingresarPieza(id: string, body: { pieza_payload: PiezaPayload }) {
    return ejecutarConAspecto(
      `API 25 POST /api/v1/jugadores/${id}/inventario`,
      201,
      { id, sku: body.pieza_payload.sku, tipo: body.pieza_payload.tipo },
      async () => {
        await this.obtenerJugadorORechazar(id);
        const payload = body.pieza_payload;
        const origen: OrigenPieza = payload.origen ?? 'FABRICA';
        const hp_actual = resolverHpInicial(origen, payload.hp_actual);

        const pieza_instancia_id = this.generarId('pza');
        const nuevaPieza: Pieza = {
          _id: pieza_instancia_id,
          jugador_id: id,
          sku: payload.sku,
          nombre_item: payload.nombre_item,
          tipo: payload.tipo,
          fuerza_bono: payload.fuerza_bono,
          defensa_bono: payload.defensa_bono,
          precio_lista: payload.precio_lista,
          hp_actual,
          hp_max: 100,
          imagen_url: payload.imagen_url,
          origen,
          created_at: new Date(),
        };

        await this.piezasRepo.crear(nuevaPieza);

        let robot_id: string | null = null;
        if (payload.tipo === 'chasis') {
          robot_id = this.generarId('rob');
          const armas_ids: string[] = [];
          let escudo_id: string | null = null;

          // Si proviene de subasta con piezas_adjuntas, se insertan en paralelo
          if (payload.piezas_adjuntas && payload.piezas_adjuntas.length > 0) {
            const adjuntasRes = await Promise.allSettled(
              payload.piezas_adjuntas.map((adj) => {
                const adjOrigen: OrigenPieza = adj.origen ?? origen;
                const adjPieza: Pieza = {
                  _id: this.generarId('pza'),
                  jugador_id: id,
                  sku: adj.sku,
                  nombre_item: adj.nombre_item,
                  tipo: adj.tipo,
                  fuerza_bono: adj.fuerza_bono,
                  defensa_bono: adj.defensa_bono,
                  precio_lista: adj.precio_lista,
                  hp_actual: resolverHpInicial(adjOrigen, adj.hp_actual),
                  hp_max: 100,
                  imagen_url: adj.imagen_url,
                  origen: adjOrigen,
                  created_at: new Date(),
                };
                return this.piezasRepo.crear(adjPieza);
              })
            );

            for (const r of adjuntasRes) {
              if (r.status === 'fulfilled') {
                if (r.value.tipo === 'arma' && armas_ids.length < 2) armas_ids.push(r.value._id);
                if (r.value.tipo === 'escudo' && !escudo_id) escudo_id = r.value._id;
              }
            }
          }

          const now = new Date();
          const nuevoRobot: Robot = {
            _id: robot_id,
            jugador_id: id,
            nombre_robot: `${payload.nombre_item}-${robot_id}`,
            chasis_pieza_id: pieza_instancia_id,
            armas_ids,
            escudo_id,
            hp_actual,
            hp_max: 100,
            created_at: now,
            updated_at: now,
          };

          await this.robotsRepo.crear(nuevoRobot);
        }

        return { pieza_instancia_id, robot_id, asignada: true };
      }
    );
  }

  // API 26: POST /api/v1/jugadores/:id/embargo-piezas
  procesarEmbargo(id: string, body: { piezas_confiscadas_ids: string[]; motivo?: MotivoEmbargo }) {
    return ejecutarConAspecto(
      `API 26 POST /api/v1/jugadores/${id}/embargo-piezas`,
      200,
      { id, ...body, motivo: body.motivo ?? 'EMBARGO' },
      async () => {
        await this.obtenerJugadorORechazar(id);
        const robots = await this.robotsRepo.buscarTodos((r) => r.jugador_id === id);

        const operaciones = body.piezas_confiscadas_ids.map(async (targetId) => {
          const esRobot = robots.find((r) => r._id === targetId);
          if (esRobot) {
            await this.robotsRepo.eliminar(esRobot._id);
            await Promise.allSettled([
              this.piezasRepo.eliminar(esRobot.chasis_pieza_id),
              ...esRobot.armas_ids.map((aId) => this.piezasRepo.eliminar(aId)),
              ...(esRobot.escudo_id ? [this.piezasRepo.eliminar(esRobot.escudo_id)] : []),
            ]);
            return targetId;
          }

          // Desequipar de cualquier robot si la pieza está montada
          for (const robot of robots) {
            if (robot.armas_ids.includes(targetId) || robot.escudo_id === targetId) {
              await this.robotsRepo.actualizar(robot._id, {
                armas_ids: robot.armas_ids.filter((a) => a !== targetId),
                escudo_id: robot.escudo_id === targetId ? null : robot.escudo_id,
                updated_at: new Date(),
              });
            }
          }

          const eliminada = await this.piezasRepo.eliminar(targetId);
          if (!eliminada) {
            throw new WarBotsError(404, 'PIEZA_NO_ENCONTRADA', `No se encontró ${targetId} para embargo.`);
          }
          return targetId;
        });

        const resultados = await Promise.allSettled(operaciones);
        const removidas = resultados
          .filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled')
          .map((r) => r.value);

        return { removidas, inventario_actualizado: true };
      }
    );
  }

  // API 27: POST /api/v1/jugadores/:id/robots/ensamblar
  ensamblarRobot(
    id: string,
    body: { robot_id: string; armas_ids: string[]; escudo_id?: string | null }
  ) {
    return ejecutarConAspecto(
      `API 27 POST /api/v1/jugadores/${id}/robots/ensamblar`,
      200,
      { id, ...body },
      async () => {
        if (body.armas_ids.length > 2) {
          throw new WarBotsError(400, 'LIMITE_ARMAS', 'Un robot puede equipar máximo 2 armas.');
        }

        const robot = await this.robotsRepo.buscarPorId(body.robot_id);
        if (!robot || robot.jugador_id !== id) {
          throw new WarBotsError(404, 'ROBOT_NO_ENCONTRADO', `Robot ${body.robot_id} no pertenece al jugador.`);
        }

        const [chasisRes, armasRes, escudoRes] = await Promise.allSettled([
          this.piezasRepo.buscarPorId(robot.chasis_pieza_id),
          Promise.all(body.armas_ids.map((aId) => this.piezasRepo.buscarPorId(aId))),
          body.escudo_id ? this.piezasRepo.buscarPorId(body.escudo_id) : Promise.resolve(null),
        ]);

        if (chasisRes.status === 'rejected' || !chasisRes.value) {
          throw new WarBotsError(404, 'CHASIS_NO_ENCONTRADO', 'Chasis del robot no encontrado.');
        }
        const chasis = chasisRes.value;
        const armas = armasRes.status === 'fulfilled' ? armasRes.value.filter((p): p is Pieza => Boolean(p)) : [];
        const escudo = escudoRes.status === 'fulfilled' ? escudoRes.value : null;

        await this.robotsRepo.actualizar(robot._id, {
          armas_ids: body.armas_ids,
          escudo_id: body.escudo_id ?? null,
          updated_at: new Date(),
        });

        const stats = calcularStatsRobot(chasis, armas, escudo);
        return {
          robot_id: robot._id,
          fuerza_total: stats.fuerza_total,
          defensa_total: stats.defensa_total,
        };
      }
    );
  }

  // API 28: POST /api/v1/jugadores/:id/robots/desmontar
  desmontarRobot(id: string, body: { robot_id: string }) {
    return ejecutarConAspecto(
      `API 28 POST /api/v1/jugadores/${id}/robots/desmontar`,
      200,
      { id, ...body },
      async () => {
        const robot = await this.robotsRepo.buscarPorId(body.robot_id);
        if (!robot || robot.jugador_id !== id) {
          throw new WarBotsError(404, 'ROBOT_NO_ENCONTRADO', `Robot ${body.robot_id} no encontrado.`);
        }

        const chasis = await this.piezasRepo.buscarPorId(robot.chasis_pieza_id);
        if (!chasis) {
          throw new WarBotsError(404, 'CHASIS_NO_ENCONTRADO', 'No se encontró el chasis base.');
        }

        await this.robotsRepo.actualizar(robot._id, {
          armas_ids: [],
          escudo_id: null,
          updated_at: new Date(),
        });

        return {
          robot_id: robot._id,
          estado: 'CHASIS_NUDO' as const,
          stats_base: {
            fuerza: chasis.fuerza_bono,
            defensa: chasis.defensa_bono,
          },
        };
      }
    );
  }

// API 29: GET /api/v1/jugadores/:id/robots/alineacion
consultarAlineacion(id: string) {
  return ejecutarConAspecto(
    `API 29 GET /api/v1/jugadores/${id}/robots/alineacion`,
    200,
    { id },
    async () => {
      const [jugadorRes, robotsRes, piezasRes] = await Promise.allSettled([
        this.obtenerJugadorORechazar(id),
        this.robotsRepo.buscarTodos((r) => r.jugador_id === id),
        this.piezasRepo.buscarTodos((p) => p.jugador_id === id),
      ]);

      if (jugadorRes.status === 'rejected') throw jugadorRes.reason;
      const robots = robotsRes.status === 'fulfilled' ? robotsRes.value : [];
      const piezas = piezasRes.status === 'fulfilled' ? piezasRes.value : [];
      const piezasMap = new Map(piezas.map((p) => [p._id, p]));

      const alineacion = robots.map((r) => {
        const chasis = piezasMap.get(r.chasis_pieza_id)!;
        const armas = r.armas_ids
          .map((aId) => piezasMap.get(aId))
          .filter((p): p is Pieza => Boolean(p));
        const escudo = r.escudo_id ? piezasMap.get(r.escudo_id) ?? null : null;
        const stats = calcularStatsRobot(chasis, armas, escudo);

        return {
          robot_id: r._id,
          nombre_robot: r.nombre_robot,
          hp_actual: r.hp_actual,
          listo_combate: stats.listo_combate,
          fuerza_total: stats.fuerza_total,
          defensa_total: stats.defensa_total,
          chasis: {
            pieza_instancia_id: chasis._id,
            sku: chasis.sku,
            nombre_item: chasis.nombre_item,
            tipo: chasis.tipo,
            fuerza_bono: chasis.fuerza_bono,
            defensa_bono: chasis.defensa_bono,
            precio_lista: chasis.precio_lista,
            imagen_url: chasis.imagen_url,
            hp_actual: chasis.hp_actual,
            hp_max: chasis.hp_max,
          },
          armas: armas.map((a) => ({
            pieza_instancia_id: a._id,
            sku: a.sku,
            nombre_item: a.nombre_item,
            tipo: a.tipo,
            fuerza_bono: a.fuerza_bono,
            defensa_bono: a.defensa_bono,
            precio_lista: a.precio_lista,
            imagen_url: a.imagen_url,
            hp_actual: a.hp_actual,
            hp_max: a.hp_max,
          })),
          escudo: escudo
            ? {
                pieza_instancia_id: escudo._id,
                sku: escudo.sku,
                nombre_item: escudo.nombre_item,
                tipo: escudo.tipo,
                fuerza_bono: escudo.fuerza_bono,
                defensa_bono: escudo.defensa_bono,
                precio_lista: escudo.precio_lista,
                imagen_url: escudo.imagen_url,
                hp_actual: escudo.hp_actual,
                hp_max: escudo.hp_max,
              }
            : null,
        };
      });

      return { alineacion };
    }
  );
}
  // API 30: POST /api/v1/jugadores/:id/bancarrota/reset
  rescateBancarrota(id: string) {
    return ejecutarConAspecto(
      `API 30 POST /api/v1/jugadores/${id}/bancarrota/reset`,
      200,
      { id },
      async () => {
        const [jugadorRes, robotsRes] = await Promise.allSettled([
          this.obtenerJugadorORechazar(id),
          this.robotsRepo.buscarTodos((r) => r.jugador_id === id),
        ]);

        if (jugadorRes.status === 'rejected') throw jugadorRes.reason;
        const jugador = jugadorRes.value;
        const robots = robotsRes.status === 'fulfilled' ? robotsRes.value : [];

        if (!puedeRecibirRescate(jugador, robots)) {
          throw new WarBotsError(
            409,
            'RESCATE_NO_ELEGIBLE',
            'El rescate requiere saldo = 0, sin robots operativos (HP >= 25%) y no haberlo usado antes.'
          );
        }

        await this.jugadoresRepo.actualizar(id, {
          saldo: MONTO_RESCATE_BANCARROTA,
          rescate_utilizado: true,
          updated_at: new Date(),
        });

        return { rescate_otorgado: true, nuevo_saldo: MONTO_RESCATE_BANCARROTA };
      }
    );
  }
}

// ============================================================================
// 6. SCRIPT DE VERIFICACIÓN EN CONSOLA (APIs 21–30)
// ============================================================================

async function ejecutarPruebasModulo3(): Promise<void> {
  console.log('=== INICIO DE VERIFICACIÓN WAR-BOTS MÓDULO 3 ===');
  const service = new GarajeBilleteraService();

  // API 21: Registro
  const reg = await service.registrarJugador({ alias: 'piloto_01', email: 'piloto01@example.test' });
  const jugadorId = reg.data!.jugador_id;

  // API 22: Perfil
  await service.consultarPerfil(jugadorId);

  // API 23: Crédito y débito válido + prueba de 409 saldo insuficiente
  await service.actualizarSaldo(jugadorId, {
    monto: 300,
    operacion: 'CREDITO',
    concepto: 'premio_combate',
    referencia_operacion: 'cmb_001_premio',
  });
  await service.actualizarSaldo(jugadorId, {
    monto: 9999,
    operacion: 'DEBITO',
    concepto: 'compra_fallida',
  });

  // API 25: Ingresar chasis (crea robot en CHASIS_NUDO), arma y escudo
  const chasisRes = await service.ingresarPieza(jugadorId, {
    pieza_payload: {
      sku: 'CHA-TITAN-01',
      nombre_item: 'Chasis Titan',
      tipo: 'chasis',
      fuerza_bono: 25,
      defensa_bono: 20,
      precio_lista: 300,
      origen: 'FABRICA',
      imagen_url: 'https://ejemplo.test/piezas/chasis-01.png',
    },
  });
  const robotId = chasisRes.data!.robot_id!;

  const armaRes = await service.ingresarPieza(jugadorId, {
    pieza_payload: {
      sku: 'ARM-LASER-01',
      nombre_item: 'Láser Plasma X',
      tipo: 'arma',
      fuerza_bono: 20,
      defensa_bono: 0,
      precio_lista: 200,
      origen: 'CHATARRERIA', // Entra con hp_actual = 50 por defecto
      imagen_url: 'https://ejemplo.test/piezas/laser-01.png',
    },
  });
  const armaId = armaRes.data!.pieza_instancia_id;

  const escudoRes = await service.ingresarPieza(jugadorId, {
    pieza_payload: {
      sku: 'ESC-AEGIS-01',
      nombre_item: 'Escudo Aegis',
      tipo: 'escudo',
      fuerza_bono: 0,
      defensa_bono: 10,
      precio_lista: 150,
      origen: 'FABRICA',
      imagen_url: 'https://ejemplo.test/piezas/escudo-01.png',
    },
  });
  const escudoId = escudoRes.data!.pieza_instancia_id;

  // API 27: Ensamblar robot
  await service.ensamblarRobot(jugadorId, {
    robot_id: robotId,
    armas_ids: [armaId],
    escudo_id: escudoId,
  });

  // API 24 & 29: Inventario y Alineación para M4
  await service.consultarInventario(jugadorId);
  await service.consultarAlineacion(jugadorId);

  // API 28: Desmontar robot -> CHASIS_NUDO
  await service.desmontarRobot(jugadorId, { robot_id: robotId });

  // API 26: Embargo de pieza
  await service.procesarEmbargo(jugadorId, {
    piezas_confiscadas_ids: [armaId],
    motivo: 'EMBARGO',
  });

  // API 30: Intento de rescate cuando aún tiene saldo y robot (debe dar 409)
  await service.rescateBancarrota(jugadorId);

  console.log('\n=== FIN DE VERIFICACIÓN MÓDULO 3 ===');
}

ejecutarPruebasModulo3();
