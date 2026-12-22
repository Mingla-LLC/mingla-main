import React from "react";
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { AudienceListEntry, AudienceReachSummary, ManualGroupSummary } from "../../types/marketing";
import type { BrandPersonSummary } from "../../types/people";
import { color, space, type } from "../../constants/designSystem";
import { AudienceCard, ManualGroupCard } from "../marketing/AudienceCard";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import { Input } from "../ui/Input";
import { Sheet } from "../ui/Sheet";
import { Spinner } from "../ui/Spinner";
import { resolveBookSheetView } from "./bookSheetState";
import type { PersonEmailStatus } from "../../services/marketing/emailDeliverabilityService";
import { EMAIL_BOUNCED_LABEL, OPTED_OUT_LABEL } from "../../features/marketing/deliverabilityLabels";

/**
 * #4962 — "Email bounced" (so the host can fix a typo) or "Opted out" (the same
 * label for an unsubscribe and a spam report: a complainer is never singled out).
 */
export function EmailStatusBadge({status}:{status:PersonEmailStatus}):React.ReactElement{
  const bounced=status==="bounced";
  return <View style={[styles.emailBadge,bounced?styles.emailBadgeBounced:styles.emailBadgeOptedOut]} testID={bounced?"person-email-bounced":"person-opted-out"}><Text style={[styles.emailBadgeText,{color:bounced?color.warningText:color.text2}]}>{bounced?EMAIL_BOUNCED_LABEL:OPTED_OUT_LABEL}</Text></View>;
}

export function PeopleBlock({title,caption,count,children,elevated=false,testID,icon,minHeight}:{title:string;caption?:string;count?:string;children:React.ReactNode;elevated?:boolean;testID?:string;icon?:"target"|"users"|"branch";minHeight?:number}):React.ReactElement{
  return <GlassCard variant={elevated?"elevated":"base"} radius={elevated?"xl":"lg"} contentStyle={[styles.block,minHeight?{minHeight}:undefined]} testID={testID}>
    <View style={styles.header}>{icon?<Icon name={icon} size={icon==="target"?24:20} color={color.text3}/>:null}<View style={styles.headerCopy}><Text accessibilityRole="header" style={styles.title}>{title}</Text>{caption?<Text style={styles.caption}>{caption}</Text>:null}{/* #4972: the count sits under the title, never beside it: a long count ("1,234 followers · 980 get your Blasts") squeezed the title until "Followers" broke mid-word. */}{count?<Text style={styles.count} testID={testID?`${testID}-count`:undefined}>{count}</Text>:null}</View></View>{children}
  </GlassCard>;
}
export function DependencyStatus({status,body,testID}:{status:string;body:string;testID?:string}):React.ReactElement{return <View testID={testID} accessibilityRole="text" style={styles.dependency}><Text style={styles.status}>{status}</Text><Text style={styles.caption}>{body}</Text></View>}
const summary=(p:BrandPersonSummary):string=>p.contacts.find((c)=>c.isPrimary)?.value??p.contacts[0]?.value??"Contact details unavailable";
export function PeopleRow({person,onPress,emailStatus}:{person:BrandPersonSummary;onPress:()=>void;emailStatus?:PersonEmailStatus}):React.ReactElement{return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${person.displayName}, ${summary(person)}${emailStatus?`, ${emailStatus==="bounced"?EMAIL_BOUNCED_LABEL:OPTED_OUT_LABEL}`:""}`} accessibilityHint="Open read-only contact details" style={({pressed})=>[styles.personRow,pressed&&styles.pressed]}>
  <Avatar name={person.displayName} size="row" photo={person.avatarUrl??undefined} accessibilityLabel=" " /><View style={styles.personCopy}><Text style={styles.personName}>{person.displayName}</Text><Text style={styles.contact} numberOfLines={2}>{summary(person)}</Text>{emailStatus?<EmailStatusBadge status={emailStatus}/>:null}</View><Icon name="chevR" size={16} color={color.text3}/>
  </Pressable>}
export function BookSheet({visible,onClose,query,onSelect,onSearch,emailStatusById}:{visible:boolean;onClose:()=>void;query:ReturnType<typeof import("../../hooks/marketing/useBrandPeople").useBrandPeople>;onSelect:(p:BrandPersonSummary)=>void;onSearch:(search:string)=>void;emailStatusById?:Record<string,PersonEmailStatus>}):React.ReactElement{
  const [search,setSearch]=React.useState(""); const [debounced,setDebounced]=React.useState(""); React.useEffect(()=>{const t=setTimeout(()=>{const next=search.trim();setDebounced(next);onSearch(next)},300);return()=>clearTimeout(t)},[onSearch,search]);
  React.useEffect(()=>{if(!visible){setSearch("");setDebounced("");onSearch("")}},[onSearch,visible]);
  const view=resolveBookSheetView({kind:query.kind,rowCount:query.rows.length,hasSearch:debounced!=="",bookTotal:query.bookTotal,filteredTotal:query.filteredTotal});
  return <Sheet visible={visible} onClose={onClose} snapPoint="full" testID="people-book-sheet"><View style={styles.sheet}>
    <Text accessibilityRole="header" style={styles.title}>Your book</Text>{view.subtitle?<Text accessibilityLiveRegion="polite" style={styles.caption}>{view.subtitle}</Text>:null}
    <Input variant="search" value={search} onChangeText={setSearch} placeholder="Search name, email or phone" clearable accessibilityLabel="Search your book" />
    {view.mode==="forbidden"?null:view.mode==="loading"?<View accessibilityLiveRegion="polite" style={styles.loadingMore}><Spinner size={24}/><Text style={styles.caption}>{debounced?"Searching your book…":"Loading your book…"}</Text></View>:view.mode==="offlineEmpty"?<EmptyState title="You’re offline." description="Connect to load your book."/>:view.mode==="error"?<EmptyState title={debounced?"Couldn’t search your book.":"Couldn’t load your book."} cta={{label:"Try again",onPress:async()=>{await query.refetch()},variant:"secondary"}}/>:view.mode==="empty"?<EmptyState title={debounced?"No contacts match this search.":"No one is in your book yet."} description={debounced?undefined:"Add a person, import contacts, or Mingla will add customers as they book."} cta={debounced?{label:"Clear search",onPress:()=>setSearch("")}:undefined}/>:<>{view.status?<Text accessibilityLiveRegion="polite" style={styles.caption}>{view.status}</Text>:null}<FlatList data={query.rows} keyExtractor={(p)=>p.personId} renderItem={({item})=><PeopleRow person={item} onPress={()=>onSelect(item)} emailStatus={emailStatusById?.[item.personId]}/>} onEndReached={()=>{if(query.hasNextPage&&!query.isFetchingNextPage)void query.fetchNextPage()}} onEndReachedThreshold={0.4} ListFooterComponent={query.isFetchNextPageError?<View style={styles.loadingMore}><Text style={styles.caption}>Couldn’t load more contacts.</Text><Button label="Try again" variant="secondary" onPress={()=>void query.fetchNextPage()}/></View>:query.isFetchingNextPage?<View style={styles.loadingMore}><Spinner size={24}/><Text style={styles.caption}>Loading more contacts…</Text></View>:query.kind==="offlineStale"&&query.hasNextPage?<Text style={styles.caption}>Connect to load more.</Text>:query.hasNextPage&&Platform.OS==="web"?<Button label="Load more" variant="secondary" onPress={()=>void query.fetchNextPage()}/>:null}/></>}
  </View></Sheet>;
}
export function GroupsSheet({visible,onClose,entries,manualGroups,canCreate,reach,creatingKey,onPress,onPressManual,onCreate}:{visible:boolean;onClose:()=>void;entries:AudienceListEntry[];manualGroups:ManualGroupSummary[];canCreate:boolean;reach:Map<string,AudienceReachSummary|null>;creatingKey:string|null;onPress:(e:AudienceListEntry)=>void;onPressManual:(g:ManualGroupSummary)=>void;onCreate:()=>void}):React.ReactElement{
  const data=[...manualGroups.map((group)=>({kind:"manual" as const,group})),...entries.map((entry)=>({kind:"automatic" as const,entry}))];
  return <Sheet visible={visible} onClose={onClose} snapPoint="full" testID="people-groups-sheet"><View style={styles.sheet}>{canCreate?<><View style={styles.header}><View style={styles.headerCopy}><Text accessibilityRole="header" style={styles.title}>Groups</Text><Text style={styles.caption}>Organize people for focused campaigns.</Text></View><Button label="Create group" leadingIcon="plus" accentColor={color.accent} onPress={onCreate}/></View><FlatList data={data} keyExtractor={(item)=>item.kind==="manual"?`manual:${item.group.groupId}`:item.entry.client_key} renderItem={({item})=>item.kind==="manual"?<ManualGroupCard group={item.group} onPress={onPressManual}/>:<AudienceCard entry={item.entry} reach={reach.has(item.entry.client_key)?reach.get(item.entry.client_key):undefined} onPress={onPress} isCreating={creatingKey===item.entry.client_key} showAutomaticKind/>} contentContainerStyle={styles.listGap}/></>:<><Text accessibilityRole="header" style={styles.title}>Groups</Text><FlatList data={entries} keyExtractor={(entry)=>entry.client_key} renderItem={({item})=><AudienceCard entry={item} reach={reach.has(item.client_key)?reach.get(item.client_key):undefined} onPress={onPress} isCreating={creatingKey===item.client_key}/>} contentContainerStyle={styles.listGap}/></>}</View></Sheet>;
}
const styles=StyleSheet.create({emailBadge:{alignSelf:"flex-start",minHeight:22,paddingVertical:2,borderRadius:999,paddingHorizontal:space[2],justifyContent:"center",marginTop:4},emailBadgeBounced:{backgroundColor:color.warningTint},emailBadgeOptedOut:{backgroundColor:color.fill.tile},emailBadgeText:{...type.label},block:{gap:space[4]},header:{flexDirection:"row",alignItems:"flex-start",gap:space[2]},headerCopy:{flex:1,minWidth:0,gap:space[1]},title:{...type.h1,color:color.text1},caption:{...type.small,color:color.text3},count:{...type.caption,color:color.text2},dependency:{minHeight:64,justifyContent:"center",gap:space[1]},status:{...type.caption,fontWeight:"600",color:color.text2},personRow:{minHeight:64,flexDirection:"row",alignItems:"center",gap:space[2],paddingVertical:10,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:color.line},pressed:{opacity:.78},personCopy:{flex:1},personName:{...type.body,fontWeight:"600",color:color.text1},contact:{...type.small,color:color.text2},sheet:{flex:1,paddingHorizontal:space[4],paddingBottom:space[6],gap:space[2]},loadingMore:{minHeight:44,alignItems:"center",justifyContent:"center",gap:space[1]},listGap:{gap:space[2]}});
