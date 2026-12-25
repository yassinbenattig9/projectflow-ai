import { useSite, type Bi } from "./ctx";
import { company } from "./company";
import { SitePage, Title } from "./Shell";

// Every line is checked against docs/SECURITY.md and the code. Change it when they change.
const FACTS: { title: Bi; text: Bi }[] = [
  { title: { en: "One customer cannot see another", fr: "Un client ne peut pas en voir un autre" }, text: { en: "The rules that separate workspaces are in the database itself and apply to every read and write, whether it comes from the web, the API or the AI. Automated tests try to cross them on every change.", fr: "Les règles qui séparent les espaces sont dans la base de données elle-même. Elles s'appliquent à chaque lecture et à chaque écriture, qu'elle vienne du site, de l'API ou de l'IA. Des tests automatiques essaient de les franchir à chaque modification." } },
  { title: { en: "Data stored in Frankfurt", fr: "Des données stockées à Francfort" }, text: { en: "Database and files are in Germany, encrypted at rest (AES-256) and in transit (TLS). Some features use providers in the United States, listed in the data processing agreement.", fr: "La base et les fichiers sont en Allemagne, chiffrés au repos (AES-256) et en transit (TLS). Certaines fonctions passent par des prestataires aux États-Unis, listés dans l'accord de sous-traitance." } },
  { title: { en: "The AI has no more rights than you", fr: "L'IA n'a pas plus de droits que vous" }, text: { en: "The copilot reads only what you can read, and you confirm each change it proposes. Automatic replies are off unless your team turns them on. Your content is not used to train models.", fr: "Le copilote ne lit que ce que vous pouvez lire, et vous confirmez chaque modification proposée. Les réponses automatiques sont désactivées tant que votre équipe ne les active pas. Vos contenus ne servent pas à entraîner des modèles." } },
  { title: { en: "Internal notes stay internal", fr: "Les notes internes le restent" }, text: { en: "Requesters and customers never see them, and they are kept out of AI summaries and suggested replies.", fr: "Les demandeurs et les clients ne les voient jamais, et elles sont exclues des résumés et des réponses proposés par l'IA." } },
  { title: { en: "Secrets are not kept in clear", fr: "Pas de secret enregistré en clair" }, text: { en: "Passwords are stored as bcrypt hashes and API keys as fingerprints. Webhooks are signed, so your tools can check where they come from.", fr: "Les mots de passe sont enregistrés sous forme d'empreintes bcrypt, et les clés d'API sous forme d'empreintes. Les webhooks sont signés : vos outils peuvent vérifier leur origine." } },
  { title: { en: "A record of what changed", fr: "Une trace des changements" }, text: { en: "Changes to settings, roles and approvals are logged. Admins can read the log with the Business and Enterprise plans.", fr: "Les changements de réglages, de rôles et d'approbations sont enregistrés. Les administrateurs consultent ce journal avec les offres Business et Enterprise." } },
];

export default function Security() {
  const { l, lang, to } = useSite();
  const h2 = "text-[22px] font-medium";
  const link = "font-medium text-fg underline underline-offset-4";
  return (
    <SitePage>
      <Title title={l({ en: "Security", fr: "Sécurité" })}>{l({ en: "How your data is protected today, including what we do not have yet.", fr: "Comment vos données sont protégées aujourd'hui, y compris ce que nous n'avons pas encore." })}</Title>
      <dl className="mt-12 grid gap-x-16 md:grid-cols-2">
        {FACTS.map((f) => (
          <div key={f.title.en} className="border-t border-line py-6"><dt className="text-[17px] font-medium">{l(f.title)}</dt><dd className="mt-2 text-[15px] leading-relaxed text-mute">{l(f.text)}</dd></div>
        ))}
      </dl>
      <div className="mt-10 grid gap-x-16 gap-y-10 border-t border-line pt-10 md:grid-cols-2">
        <section>
          <h2 className={h2}>{l({ en: "What we do not have yet", fr: "Ce que nous n'avons pas encore" })}</h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-mute">
            <li>{l({ en: "No ISO 27001 or SOC 2 certificate for ProjectFlow.", fr: "Pas de certification ISO 27001 ni SOC 2 pour ProjectFlow." })}</li>
            <li>{l({ en: "No single sign-on (SAML SSO).", fr: "Pas d'authentification unique (SSO SAML)." })}</li>
            <li>{l({ en: "No contractual uptime figure.", fr: "Pas de taux de disponibilité contractuel." })}</li>
          </ul>
        </section>
        <section>
          <h2 className={h2}>{l({ en: "Report a flaw", fr: "Signaler une faille" })}</h2>
          <p className="mt-4 text-[15px] leading-relaxed text-mute">{l({ en: "Write to", fr: "Écrivez à" })} <strong className="font-medium text-fg">{company("securityEmail", lang)}</strong> {l({
            en: "with the steps to reproduce it and the effect you expect. Test only with your own workspace, do not read or change other people's data, do not overload the service, and give us time to fix the flaw before you publish it. We will not take legal action against research that follows these rules.",
            fr: "en décrivant les étapes pour la reproduire et ses effets. Testez uniquement dans votre propre espace, ne lisez pas et ne modifiez pas les données d'autrui, ne surchargez pas le service, et laissez-nous le temps de corriger avant toute publication. Nous n'engagerons pas de poursuites contre une recherche qui respecte ces règles.",
          })}</p>
        </section>
      </div>
      <p className="mt-12 text-[15px] text-mute">{l({ en: "For the contract side, read the", fr: "Pour le volet contractuel, consultez l'" })}{lang === "en" && " "}<a className={link} href={to("dpa")}>{l({ en: "data processing agreement and list of providers", fr: "accord de sous-traitance et la liste des prestataires" })}</a>.</p>
    </SitePage>
  );
}
