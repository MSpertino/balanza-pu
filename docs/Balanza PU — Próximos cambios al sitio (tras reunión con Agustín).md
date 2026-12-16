# Balanza PU — Próximos cambios al sitio

**Tras la reunión con Agustín Noé · Versión 0.3 (revisada contra el ZIP del repo) · para pasar a la IA que programa**

## Instrucciones para la IA

Este documento lista qué cambiar en el sitio `balanza-pu` (Node.js, sin framework). Trabajá por prioridad (P0, P1, P2). Después de cada punto, indicá qué archivos tocaste y cómo probarlo. No cambies lo que ya funciona. Si algo es ambiguo, dejalo configurable y avisá en lugar de inventar.

No uses ni modifiques `firmware-balanza/src-wifi` ni `docs/arquitectura-wifi.md`: por ahora el piloto funciona solo con USB y la PC local.

## 1. Qué hay hoy (según el ZIP y las capturas)

- **Pantallas:** elegir fórmula y preparación (operador, poliol cargado con atajos 190, 95 y 142,5 kg, controles previos), configuración de fórmulas (crear, editar y borrar) y pesaje con objetivo, rango, barra, semáforo, «Tarar recipiente», «OK», lista de pasos y «Finalizar».
- **Lectura real por USB:** el servidor lee el ESP32 por puerto serie (COM6 por defecto) y controla lectura estable, vieja y negativa.
- **Reglas ya implementadas:** objetivo de cada aditivo = referencia × (poliol cargado ÷ poliol de referencia), sin redondear; tolerancia en %; el rojo bloquea el OK y la tara; reinicio del aditivo actual o del último confirmado; no se registra en formulaciones finalizadas.
- **Guardado:** archivos JSON en `data/` (sesiones, fórmulas, dispositivos), que Git ignora; CSV en `/api/export.csv`.
- **Robustez:** un JSON inválido devuelve error 400 sin tumbar el servidor; hay 6 tests que pasan con `node --test test/*.test.js`.
- **Firmware (`firmware-balanza/src`):** lee el HX711 con filtro, tara y calibración por comandos `T` y `C <gramos>` en el monitor serie. El pulsador todavía no se lee.
- Las fórmulas cargadas siguen siendo **caseras de prueba**, no las reales.

## 2. Lo nuevo que surgió en la reunión

1. **Las fórmulas reales están en SAP** como BOM (lista de materiales). Hay que pedirlas a Sistemas. No se arman a mano en el sitio.
2. **Poliol:** tanque entero ≈ 190 kg (varía por proveedor), medio ≈ 95 kg y cuarto = **45 kg**. Se fracciona con la balanza grande (1 a 2 t) y una bomba, fuera de este sistema.
3. **Isocianato:** no se fracciona ni lleva aditivos (se cristaliza y daña bomba y manguera). Solo se registra como cargado.
4. **Tolerancia:** cada aditivo tiene rango bajo y alto. Si se pasa del rango, **no deja registrar ni seguir**.
5. **Tara:** no tiene rango; se puede tarar con cualquier peso (porque el recipiente varía: jarrita, balde, bidón, y queda remanente). **Se reinicia en cada cambio de material**, porque si no la tara se acumula y se pierde margen.
6. **Celda:** la de 10 kg sirve para pruebas; para producción conviene una de 20 kg o más. Un peso mayor al régimen de la celda la deforma y pierde precisión.
7. **Precisión:** hoy ±5 g. Quieren decimales de gramo en los pesos chicos (hay aditivos desde 200 g hasta 7 kg).
8. **Operación en planta:** manos sucias, así que **pulsadores físicos** y monitor lejos de las manos; botones grandes.
9. **Registro:** guardar en el mismo servidor o PC, sin Excel. Formato simple y ordenado, para sacar indicadores después y detectar dónde se erró.
10. **Conectividad:** Agustín no ve necesario wifi ni internet; la PC local alcanza. Decidido: por ahora solo USB y PC local; wifi y VM quedan fuera**.**

## 3. Puntos a confirmar antes de programar

| # | Duda | Propuesta por defecto |
| --- | --- | --- |
| 1 | Atajos de poliol: la captura muestra 142,5 kg, pero Agustín habló de **45 kg** (cuarto). | Dejar los atajos configurables: 190, 95 y 45. Confirmar si 142,5 (3/4) se usa. |
| 2 | ¿Cuánto isocianato se carga y se registra la cantidad? | Solo checkbox «cargado» por ahora. |
| 3 | ¿La tolerancia viene en SAP o la define ingeniería? | Probablemente ingeniería: agregarla en el sitio sobre lo que importe de la BOM. |
| 4 | ¿USB + PC local o wifi + VM? | Piloto con USB + PC local. Decidido; wifi queda fuera por ahora. |
| 5 | ¿Cuántos pulsadores y qué hace cada uno (OK, tara)? | Dos: OK y tara. Confirmar con Lionel. |
| 6 | ¿Capacidad final de la celda? | Capacidad configurable (hoy 10 kg). |

## 4. Cambios por prioridad

### P0 — Arreglar antes de que lo use un operario

1. **Bloquear la simulación en producción.** `POST /api/sessions/:id/simulate` está abierto: simulé 2,5 kg sin balanza y el agua quedó registrada como válida. Habilitarlo solo con una variable de entorno (por ejemplo `ALLOW_SIMULATION=1`) y, con la balanza real activa, rechazar registros cuya lectura no venga de ella.
2. **Tara obligatoria por material.** `needsTare` existe en `src/formulation.js` pero nunca se activa: se registró un material sin tarar. Después de cada OK poner `needsTare = true` y exigir `zero` antes del siguiente. Guardar cada tara (valor y hora).
3. **Quitar la tara automática al conectar.** `server.js` envía `T` al ESP32 a los 700 ms de abrir el puerto; si el servidor se reinicia con material encima, la balanza queda tarada en falso. Eliminarlo.
4. **Ordenar el firmware.** `main.cpp` usa DOUT en 22 y SCK en 23, pero el README dice DT en 23 y SCK en 22, y ubica el botón en GPIO25, el mismo pin de la tira de LEDs. Dejar documentado lo que funciona y limpiar el código de diagnóstico temporal (`dout_before_read`, lectura manual).
5. **Registro completo.** Al finalizar cada formulación, agregar un resumen legible a un archivo de texto liviano (por ejemplo registros/2026-12.txt, uno por mes, solo se agrega al final, sin Excel): fecha y hora de inicio y fin, operador, fórmula, poliol cargado, validaciones previas y, por material, objetivo, rango, peso real, tara y resultado. Sumar esos mismos datos al CSV y a los archivos de datos. No permitir finalizar con materiales faltantes (ya cumple).
6. **Tests.** Agregar `"test": "node --test test/*.test.js"` a `package.json` (hoy `node --test test/` falla) y tests para los puntos 1 y 2.

### P1 — Importante

7. **Importar fórmulas de la BOM de SAP** (CSV o Excel) con validaciones. Editar y borrar fórmulas queda solo para administrador (hoy cualquiera puede borrarlas).
8. **Aditivos en gramos**, con un decimal si la balanza lo permite. El poliol sigue en kg.
9. **Atajos de poliol configurables:** 190, 95 y 45 kg (hoy muestra 142,5).
10. **Pulsadores físicos.** Definir con Lionel el pin del OK y de la tara, leerlos en el firmware (hoy `updateButton` deja el botón siempre en falso) y que actúen igual que los botones de pantalla.
11. **Calibración desde la web** (solo administrador, con PIN): tarar en vacío, apoyar un peso conocido e ingresar su valor. Hoy se hace con los comandos `T` y `C` en el monitor serie.
12. **Aviso de sobrecarga:** capacidad de la celda configurable (10 kg hoy) y aviso a partir del 80 %.
13. **Protección mínima de la API** antes de abrir el servidor a otras PC con `npm run start:lan`: PIN de administrador para fórmulas, calibración y dispositivos. Mientras corra en `127.0.0.1` con USB, el riesgo es bajo.

### P2 — Mejoras

14. **Historial** consultable en pantalla, con filtro por fórmula y fecha.
15. **Operador** elegido de una lista o con identificación simple (hoy es texto libre).
16. **Copia de seguridad de `data/`**, que no está en Git. Pasar a SQLite solo si crece el volumen o hace falta consultar.
17. **Limpiar el repo:** quitar `chat-build-upload.txt` y `platformio-NB-PASANTE16.ini`, y revisar si `esp32-hola-mundo` y `test-esp32-b17` ya no sirven.
18. **Reducir la consulta a `/api/devices`**, que la pantalla hace cada 100 ms.

## 5. Criterios de aceptación mínimos

- Con peso por encima del máximo, el botón OK está bloqueado y el servidor rechaza el registro (ya cumple).
- Sin la variable de simulación, `/simulate` devuelve error y no se puede registrar un peso inventado.
- No se registra el siguiente material sin tarar antes, y cada tara queda guardada.
- Reiniciar el servidor con material sobre la balanza no la tara.
- Una formulación completa queda guardada tras reiniciar el servidor (ya cumple) y no se puede finalizar con materiales faltantes (ya cumple).
- Al finalizar, se agrega un resumen legible a un .txt mensual liviano (sin Excel), y el CSV incluye poliol cargado, validaciones previas, tara de cada material y hora de fin.
- Un JSON inválido devuelve error 400 y el servidor sigue funcionando (ya cumple).
- `npm test` corre y pasa, incluidos los tests nuevos.

## 6. Pendientes fuera del código

- **Pedir a Sistemas la BOM de SAP:** código y descripción del material, cantidad por base, unidad, orden de carga y si hay tolerancia. Un archivo de ejemplo de 1 o 2 fórmulas alcanza para empezar.
- **Celda de mayor capacidad** (20 kg o más) y medición de ruido con pesos patrón para conocer la precisión real.
- **Confirmar con Lionel** el cableado de los pulsadores y de la tira de LEDs, y que GPIO22 y GPIO23 son DOUT y SCK.
- **Actualizar la documentación** (etapas 4 y 5) con lo que surgió en la reunión.
- **Fuera de alcance por ahora:** wifi, VM y la carpeta `firmware-balanza/src-wifi`.

## 7. Estado de las mejoras inspiradas en los manuales Binsol

Esta sección resume lo implementado en el proyecto. Los manuales se usaron únicamente como referencia funcional; no se copió su texto ni su diseño.

### 1. Instrucciones previas por material — implementado

- Cada material puede tener una instrucción previa, por ejemplo `Agregar agua lentamente`.
- La instrucción aparece en un modal antes de iniciar la pesada.
- El operador debe confirmarla antes de poder pesar.
- La confirmación guarda fecha y hora dentro de la formulación y del registro.

### 2. Tolerancias por material — implementado

- Se admite tolerancia porcentual o absoluta en kg.
- La dirección puede ser `ambos lados` o `solo hacia arriba`.
- El comportamiento anterior se mantiene como valor predeterminado: tolerancia porcentual y ambos lados.
- El rango visual se calcula según la configuración de cada material.

### 3. Versiones y estado de fórmulas — implementado

- Las fórmulas tienen versión y estado activa/inactiva.
- Solo las versiones activas aparecen para iniciar una pesada.
- Al editar una fórmula ya utilizada se crea una nueva versión y la anterior queda inactiva.
- Cada formulación finalizada guarda la versión utilizada.
- La pantalla de fórmulas permite filtrar activas, inactivas o todas, buscar y paginar.

### 4. Nota opcional por material — implementado

- El operador puede agregar una nota breve al material pesado.
- La nota queda guardada en la formulación, el historial y el TXT descargable.

### 5. Registro de eventos — implementado con almacenamiento local JSON

- Se registran eventos de tara, reinicio/anulación y calibración.
- Los eventos se guardan en `data/sessions.json` para no crear archivos TXT locales automáticamente.
- Desde `Ver registros` se pueden descargar los eventos de un día cuando sea necesario.
- El TXT mensual también se genera bajo demanda desde los datos guardados.

### 6. Calibración y aviso de antigüedad — implementado

- Cada calibración exitosa guarda fecha, hora y peso patrón.
- El factor queda pendiente de informar hasta que el firmware lo exponga.
- La pantalla `Calibrar balanza` muestra la última calibración y un aviso rojo cuando supera el intervalo configurado.
- El intervalo productivo actual es de 30 días.
- Puede cambiarse técnicamente con `CALIBRATION_INTERVAL_MINUTES`; no se modifica desde la pantalla del operador.
- El aviso no bloquea el pesaje.

### Verificación

- `npm test` pasa correctamente.
- El proyecto mantiene el alcance USB + PC local.
- No se modificaron wifi, roles/login, importación de BOM SAP, gramos ni pulsadores como parte de estas mejoras.
