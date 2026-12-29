/** Aviso corto para el pie de cada pantalla y para el informe que se descarga. */
export const NOTICE = 'Informe hecho con ayuda de IA a partir de publicaciones de terceros. Puede tener errores o datos viejos. Una denuncia o una investigación no prueban culpabilidad. Revisá la fuente antes de difundir un dato.';

/** Borrador: tiene que revisarlo un abogado antes de publicar la aplicación. */
export function Disclaimer() {
  return <>
    <p>La información viene de publicaciones de terceros: medios, organismos y registros públicos. Un sistema de inteligencia artificial la busca, la resume y la clasifica. Puede estar incompleta, desactualizada o equivocada, y puede confundir a personas con el mismo nombre.</p>
    <ul>
      <li>Una denuncia, una investigación o una acusación no prueban culpabilidad. Toda persona es inocente hasta que una condena firme diga lo contrario.</li>
      <li>El informe, el puntaje y el veredicto no son documentos oficiales, certificados de antecedentes ni asesoramiento legal.</li>
      <li>Que no aparezca un dato no significa que no exista.</li>
      <li>No controlamos los sitios enlazados ni lo que publican.</li>
      <li>Antes de difundir un dato o tomar una decisión, abrí la fuente y verificalo. Quien usa o difunde la información es responsable de ese uso.</li>
    </ul>
  </>;
}
/** Cada afirmación describe algo que hace el código; tests/impartiality.test.ts comprueba la cuenta y el veredicto. */
export function Impartiality() {
  return <>
    <p>Esta aplicación no está hecha a favor ni en contra de ningún partido, candidato o gobierno. Podés comprobarlo así:</p>
    <ul>
      <li>El puntaje sale de una tabla fija y pública, igual para todos.</li>
      <li>El partido, el nombre y el cargo no entran en la cuenta. Con los mismos antecedentes, el puntaje es el mismo.</li>
      <li>La IA recibe las mismas instrucciones para todas las personas. Si escribís un partido, tiene indicado usarlo solo para identificar a la persona.</li>
      <li>Vos elegís a quién investigar y comparar. La aplicación no recomienda personas ni dice a quién votar.</li>
      <li>Las encuestas se muestran aparte. No cambian el puntaje ni el veredicto.</li>
      <li>Las críticas políticas, las opiniones y las promesas incumplidas no restan puntos.</li>
    </ul>
    <p>Hay un límite que no podemos eliminar: los medios pueden tener su propia línea, algunas personas reciben más cobertura que otras y la IA puede equivocarse. Por eso cada antecedente muestra su fuente.</p>
  </>;
}
export function LegalPage() {
  return <article className="about">
    <h1>Responsabilidad e imparcialidad</h1>
    <h2>Descargo de responsabilidad</h2><Disclaimer />
    <h2>Sin sesgo político</h2><Impartiality />
  </article>;
}
