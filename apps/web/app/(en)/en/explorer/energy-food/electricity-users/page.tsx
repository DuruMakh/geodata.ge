import { electricityUsersPageMetadata, renderElectricityUsersPage } from "../../../../../../lib/pages/electricity-users";
export const generateMetadata = () => electricityUsersPageMetadata("en");
export default function Page() { return renderElectricityUsersPage("en"); }
