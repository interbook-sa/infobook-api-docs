# Interbook API Docs

Portal estático de la API externa de Interbook. El contenido vive en JSON y la interfaz solo lo muestra. No tiene backend ni base de datos.

Este proyecto está fuera de `Interbook_Dev` para versionarlo en su propio repositorio. La API que documenta sigue en `C:\Users\desarrollo01\source\repos\Interbook_Dev\Interbook.Infobook.WebApi.Externa`.

## Requisitos

- Node.js 20 o superior.

## Ejecutar en local

```powershell
cd C:\Users\desarrollo01\source\repos\Interbook.ApiDocs
npm install
npm run dev
```

Abrí `http://localhost:4173`.

## Comprobar el contenido

```powershell
npm run validate
```

El script confirma que cada página del catálogo existe, que el método y la ruta coinciden con el contrato verificado, que los ejemplos son JSON y que los cURL de Bash y PowerShell quedan en una sola línea, con `Content-Type` y con el header `Authorization` solo cuando la operación lo usa.

## Publicar

```powershell
npm run build
```

El resultado queda en `dist/`. Se puede servir con cualquier hosting de archivos estáticos. No hace falta IIS ni la API de Interbook para ver la documentación.

## Datos de ejemplo

El botón **Datos de ejemplo** cambia la URL base, el usuario, la contraseña ilustrativa y el token que aparecen en los cURL. Esos valores se guardan en el navegador y no se envían a Interbook.

En PowerShell usá la pestaña **PowerShell**: el comando llama a `curl.exe`, porque `curl` en Windows es un alias de `Invoke-WebRequest`.

## Probar la API desde el navegador

Cada endpoint tiene, en el panel de la derecha, dos vistas: **Ejemplos de código** (los cURL de Bash y PowerShell de siempre) y **Probar**. El botón **Probar** junto a la ruta abre la segunda.

- **Probar** arma la solicitud con el mismo JSON del endpoint: método, ruta, parámetros `path` y `query`, y el `request` como body. Se puede editar como JSON o, si el body es un objeto plano, campo por campo. Muestra el HTTP, el tiempo, el tamaño, el cuerpo formateado y los headers que el navegador deja leer. También copia la solicitud enviada como cURL.
- **Login** desde la consola guarda el JWT devuelto y lo manda como `Authorization: Bearer` en las demás operaciones. Con credenciales incorrectas la API responde HTTP 200 con un texto: la consola lo avisa y no cambia el token.
- **Autorizar**, en el encabezado, muestra el token activo y su vencimiento, y permite pegar otro o cerrar sesión. Cerrar sesión borra el token de la página; no lo revoca en la API.

El token queda en `sessionStorage` de esa pestaña y se borra al cerrarla. La contraseña y los bodies editados quedan solo en memoria. Los ejemplos publicados siguen usando `TU_TOKEN`.

Las solicitudes salen del navegador hacia la URL base de **Datos de ejemplo**. Funciona porque `AuthController` y `wmsController` tienen `EnableCors(origins: "*")` en la API. Si una operación nueva vive en un controlador sin CORS, la consola muestra "Sin respuesta legible" y el cURL sigue sirviendo.

La consola ejecuta operaciones reales: un alta o una anulación desde **Probar** impacta en la cuenta del token.

## Administrar el contenido

Abrí `http://localhost:4173/admin.html`. El panel edita el mismo JSON que lee la documentación, pero **no escribe los archivos del sitio**.

Hay tres momentos distintos:

1. **Publicado.** Lo que ven los clientes. Son los archivos de `public/content/`.
2. **Borrador local.** Lo que se edita en el panel. Queda en el navegador (`localStorage`). Otro navegador no lo ve.
3. **Exportación.** Un paquete `interbook-docs.json`, o los archivos sueltos si el navegador permite elegir una carpeta. Publicar es reemplazar `public/content/` con esa copia y volver a desplegar el sitio.

La vista previa con borrador abre la documentación pública en este navegador y lo avisa con una franja. Sin `?preview=draft`, la página pública ignora el borrador.

Antes de importar, el panel valida el JSON y guarda una copia del borrador actual. Una operación que ya está en `src/content/contracts.js` no se puede borrar ni cambiar de método o ruta: ese archivo no es la API. Una operación nueva se agrega sin tocar `src/`.

## Dónde está cada cosa

| Ruta | Rol |
|---|---|
| `public/content/site.json` | URL base y valores ilustrativos |
| `public/content/catalog.json` | Orden del menú |
| `public/content/endpoints/*.json` | Un archivo por operación |
| `public/content/guides/*.json` | Guías |
| `public/content/shared/error-codes.json` | Códigos `messages.code` |
| `src/` | Documentación pública. No lleva el texto de los endpoints |
| `src/console.js` y `src/session.js` | Consola **Probar** y token de la pestaña |
| `admin.html` y `src/admin/` | Panel. No lo mezcla con la vista pública |
| `src/content/contracts.js` | Método y ruta verificados contra la API |

Para agregar o corregir una operación, seguí `AGENTS.md`. El inventario de lo que se documentó y lo que quedó afuera está en `ANALISIS.md`.
