import { render } from "preact";
import { useState } from "preact/hooks";
import { useOptional } from "./components/lazy-management";
import { App, type AppProps } from "./app";
import { useViewer, viewerAPI } from "./hooks/use-viewer";
import "./ui/index.css";
import "./styles.css";

const loadManagement = () => import("./hooks/use-management");

function LiveViewer() {
  const props=useViewer(viewerAPI);
  const [management,setManagementProps]=useState<Partial<AppProps>>({});
  const { Content: Management } = useOptional(loadManagement);
  return <><App {...props} {...management}/>{Management&&<Management viewer={props} refresh={props.refreshCatalog} recovered={props.onRecovered} onChange={setManagementProps}/>}</>;
}
render(<LiveViewer />, document.getElementById("app")!);
