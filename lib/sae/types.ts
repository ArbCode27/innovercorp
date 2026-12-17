/** Tipos canónicos SAE Plus (réplica del patrón Innover-Flow). */

export type SaeCredentials = {
  apiToken: string;
  apiConnect: string;
};

export type SaeConfig = {
  baseUrl: string;
  apiToken: string;
  apiConnect: string;
  testContractId?: string | null;
};

export type SaePagination = {
  limit: number;
  nextPageToken?: string | null;
  total?: number | null;
};

export type SaeAbonadoListItem = {
  abonadoId: string;
  nroContrato: string;
  nroCuentaPago?: string;
  cedula: string;
  nombreAbonado: string;
  estadoContrato: string;
  direccionServicio?: string;
  franquiciaNombre?: string;
};

export type SaeAbonadoDetalle = {
  abonadoId: string;
  nroContrato: string;
  nroCuentaPago?: string;
  cedula: string;
  nombreAbonado: string;
  estadoContrato: string;
  direccionServicio?: string;
  fechaAlta?: string;
  franquicia?: { id?: string; nombre?: string };
  contrato?: Record<string, unknown>;
  datosContacto?: {
    email?: string | null;
    telefono?: string | null;
    telefonoMovil?: string | null;
  };
  clasificacion?: Record<string, unknown>;
  facturacion?: Record<string, unknown>;
};

export type SaeAbonadoSaldo = {
  abonadoId: string;
  saldoActual: number;
  suscripcion: number;
  montoPendienteConciliar: number;
  fechaCorte?: string | null;
  ultimoPago?: {
    fecha?: string | null;
    monto?: number | null;
    referencia?: string | null;
  } | null;
};

export type SaeAbonadoResumen = {
  abonadoId: string;
  nroContrato: string;
  estadoContrato: string;
  saldoActual: number;
  suscripcion: number;
  montoPendienteConciliar: number;
  ultimoPago?: Record<string, unknown> | null;
  cantidadPagosValidos?: number;
  suscripcionPorCategoria?: Record<string, number>;
  suscripcionPorEstado?: Record<string, number>;
  deudaPorCategoria?: Record<string, number>;
  ultimaFactura?: Record<string, unknown> | null;
};

export type SaeServicioItem = {
  contratoServicioId: string;
  servicioId: string;
  nombreServicio: string;
  categoriaServicio?: string;
  estadoServicio: string;
  cantidad: number;
  costo: number;
  iva: number;
  fechaAlta?: string;
};

export type SaeMovimientoEstadoCuenta = {
  movimientoId: string;
  fecha: string;
  tipoDocumento: string;
  numeroDocumento?: string;
  descripcion?: string;
  cargo: number;
  abono: number;
  saldo: number;
  estadoPago?: string;
  observacion?: string | null;
  anulado: boolean;
};

export type SaeFacturaItem = {
  documentoId: string;
  numeroDocumento: string;
  tipoDocumento: string;
  fechaDocumento: string;
  periodo?: string;
  monto: number;
  estadoDocumento: string;
  observacion?: string | null;
};

export type SaePagoAplicadoItem = {
  pagoId: string;
  fechaPago: string;
  monto: number;
  estadoPago: string;
  numeroDocumento?: string;
  referencia: string;
  fechaDeposito?: string;
  periodoAplicado?: string;
  observacion?: string | null;
  anulado: boolean;
};
