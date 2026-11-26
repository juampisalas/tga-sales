# Planilla de prospección

Fecha: 2026-11-16

La prospección por su cuenta guarda personas en una hoja de Google Sheets de la cuenta de quien opera el panel. Esa hoja es la base de contactos. El jefe abre, una vez por semana, la pestaña de esa semana.

La búsqueda diaria de Sales Navigator, Surfe y HubSpot no escriben en esta hoja.

## Hoja

La hoja ya existe: `TGA Prospección`, id `182UcIaq_u4TvzA9sMNj3wH5xkwxNNYlf`. El servicio escribe en esa. No crea otra.

Pestaña `Base`: todas las personas guardadas. Una fila por LinkedIn. La fila 2 tiene la nota de uso. Las personas empiezan en la fila 3.

Pestaña de la semana: `Semana YYYY-MM-DD`, con el lunes de esa semana en `America/Santiago`. Ahí van solo las personas nuevas de esa semana, hasta 200. La pestaña se crea cuando entra la primera persona de la semana.

Columnas, en las dos pestañas y en este orden:

`país`, `nombre`, `cargo`, `empresa`, `linkedin`, `señal`, `fecha`

`fecha` es el día en que se agregó la fila, `YYYY-MM-DD`, en `America/Santiago`. La búsqueda no la trae: la escribe el servicio online al guardar.

El LinkedIn se guarda sin query string y sin barra final. La comparación para repetidos usa esa forma, en minúsculas el dominio. Sirve un perfil `linkedin.com/in/` o `linkedin.com/pub/`.

Si esa URL ya está en `Base`, no se agrega a `Base` ni a la semana. Si la búsqueda no trae un LinkedIn público citado, esa persona no entra. Si la semana cierra con menos de 200, la pestaña muestra las que sí entraron.

## Cada clic

El botón `Arrancar prospección` está en el panel de esta Mac. El clic manda la búsqueda a un servicio online y la página puede cerrarse: la Mac no tiene que seguir prendida ni conectada. El servicio busca en la web pública, filtra y escribe la hoja. Al volver a abrir el panel, el avance sale de la hoja.

El pedido sigue siendo empresas que necesitan capacitarse y perfiles senior de capacitación, L&D, desarrollo organizacional o diseño instruccional. En Chile también RR. HH., HSE o compliance. Países: Chile, México, Brasil, Estados Unidos, Argentina y Colombia.

Cada fila que vuelve tiene país, nombre, cargo, empresa, LinkedIn y una señal corta. Una corrida acepta como máximo 12 personas, y solo si su LinkedIn está entre las páginas citadas por la búsqueda.

El servicio lee `Base`, descarta los LinkedIn ya guardados y los que no caben en el cupo de 200 de la semana, y agrega el resto a `Base` y a la pestaña de la semana.

La página muestra el avance de la semana, por ejemplo `37 de 200`, y el enlace de la hoja. Otro clic, con la Mac abierta, sigue sumando gente nueva. Si esa búsqueda no deja personas nuevas, no agrega filas. Si la semana ya tiene 200, el botón no dispara otra búsqueda paga.

La clave de OpenAI y la conexión de Google viven en el servicio online. El panel solo guarda la dirección de ese servicio para poder apretar el botón.

La pregunta de descargar el CSV sigue en el panel. Bajar el archivo es aparte de guardar en la hoja. El CSV usa las mismas columnas, incluida la fecha, y sale de la hoja.

## Google

En el panel hay un botón para conectar Google una vez. La sesión usa OAuth con permiso para crear y editar solo archivos de esta aplicación (`drive.file`) y para escribir en Sheets. El refresh token y el id de la hoja quedan en `.env`, que no se commitea. `.env.example` nombra las claves vacías:

`GOOGLE_SHEETS_CLIENT_ID`, `GOOGLE_SHEETS_CLIENT_SECRET`, `GOOGLE_SHEETS_REFRESH_TOKEN`, `GOOGLE_SPREADSHEET_ID`

Quien opera el panel crea, una vez, el cliente OAuth en Google Cloud y pega el id y el secreto en `.env`. Después de conectar, comparte el enlace con su jefe desde Google. Esta aplicación no manda invitaciones.

Si Google no está conectado, la búsqueda no arranca. Si guardar falla, esas personas no quedan marcadas como guardadas. Si la hoja fue borrada, el panel lo dice. Conectar de nuevo crea una hoja nueva y guarda su id. Una búsqueda no crea otra hoja.

## Límites

No se inicia sesión en LinkedIn, no se mandan mensajes y no se usa Surfe para esta lista. No se inventan personas para completar las 200. La prospección sigue separada de la campaña diaria.

## Pruebas

Sin llamar a Google ni a OpenAI:

- Normalizar un LinkedIn y tratar como repetida la misma URL con parámetros de seguimiento.
- Rechazar una fila sin LinkedIn citado.
- Nombrar la semana por el lunes de Chile.
- Un cliente de Sheets falso agrega solo URLs nuevas, escribe en `Base` y en la semana, y corta en 200.
- El botón avisa al servicio y no espera a que la búsqueda termine.
- El panel muestra el avance leyendo la hoja, y no arranca la búsqueda si la semana está llena o si Google no está conectado.
