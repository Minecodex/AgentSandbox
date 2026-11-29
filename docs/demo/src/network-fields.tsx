import { useState } from "react";
import { splitWords } from "./controls";
import { networkPolicyLabel, type NetworkPolicy } from "./network-policy";
import { Field, Pick, useWords } from "./ui";

export function NetworkFields({ policy, onChange, test, disabled }: {
  policy: NetworkPolicy;
  onChange: (policy: NetworkPolicy) => void;
  test?: string;
  disabled?: boolean;
}) {
  const t = useWords(), title = t("出站网络策略", "Egress network policy");
  const hosts = policy.mode === "allowlist" ? policy.hosts.join(", ") : "";
  const [draft, setDraft] = useState<{ hosts: string; text: string }>();
  return (
    <>
      <Field title={title}>
        {disabled ? <input readOnly value={networkPolicyLabel(policy, t)} /> : (
          <Pick
            label={title}
            test={test && `${test}-mode`}
            value={policy.mode}
            change={(value) => {
              setDraft(undefined);
              if (value === "allowlist") onChange({ mode: "allowlist", hosts: [] });
              else onChange({ mode: value === "deny" ? "deny" : "inherit" });
            }}
            options={[
              ["inherit", networkPolicyLabel({ mode: "inherit" }, t)],
              ["allowlist", t("仅允许所列域名", "Allow listed domains")],
              ["deny", networkPolicyLabel({ mode: "deny" }, t)],
            ]}
          />
        )}
      </Field>
      {policy.mode === "allowlist" && !disabled && (
        <Field title={t("允许出站的域名", "Allowed egress domains")}>
          <input
            data-testid={test && `${test}-hosts`}
            value={draft?.hosts === hosts ? draft.text : hosts}
            placeholder="fixtures.example.invalid"
            onChange={(e) => {
              const text = e.target.value;
              const next = splitWords(text);
              setDraft({ hosts: next.join(", "), text });
              onChange({ mode: "allowlist", hosts: next });
            }}
          />
        </Field>
      )}
    </>
  );
}
